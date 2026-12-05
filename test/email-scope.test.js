const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');

test('only Provisionarr requesters get completions; failures are grouped for requesters and owner', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-email-scope-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  let queue = [], pageReads = 0;
  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture');
    res.setHeader('content-type', 'application/json');
    if (url.pathname.endsWith('/queue')) {
      pageReads++;
      const page = Number(url.searchParams.get('page'));
      return res.end(JSON.stringify({records: queue.slice((page - 1) * 100, page * 100), totalRecords: queue.length}));
    }
    if (url.pathname.endsWith('/movie')) return res.end(JSON.stringify([{id: 90, title: 'External movie', hasFile: true}]));
    res.end(JSON.stringify([{id: 10, title: 'Example Series', seasons: [{seasonNumber: 2, statistics: {episodeCount: 3, episodeFileCount: 3}}]}, {id: 99, title: 'External series', statistics: {episodeCount: 1, episodeFileCount: 1}}]));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  process.env.SONARR_URL = process.env.RADARR_URL = `http://127.0.0.1:${upstream.address().port}`;
  process.env.PROVISIONARR_REQUEST_LOG = path.join(root, 'requests.json');
  process.env.PROVISIONARR_MEDIA_ROOT = root;
  const users = [{id: 'owner', email: 'owner@example.com', role: 'owner'}, {id: 'a', email: 'a@example.com', role: 'user'}, {id: 'b', email: 'b@example.com', role: 'user'}, {id: 'missing', role: 'user'}, {id: 'optout', email: 'optout@example.com', role: 'user', preferences: {notifications: false}}];
  const writeRequests = records => fs.writeFileSync(process.env.PROVISIONARR_REQUEST_LOG, JSON.stringify(records));
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify(users));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({smtpHost: 'smtp.example.test', smtpFrom: 'sender@example.com', minFreeGb: 1, minFreePercent: 1}));
  const messages = [], original = Module._load;
  Module._load = function(name, ...args) {
    if (name === 'nodemailer') return {createTransport: () => ({sendMail: async message => { messages.push(message); return {accepted: [message.to]}; }})};
    return original.call(this, name, ...args);
  };
  t.after(() => { Module._load = original; });
  const {checkNotifications} = require('../server');
  writeRequests([]);
  await checkNotifications(0);
  assert.equal(messages.length, 0, 'external completed ARR items must not produce email');

  writeRequests(users.map(user => ({id: user.id, service: 'Fixture', title: `Request ${user.id}`, requestedBy: user.id, status: 'available'})).concat([{id: 'deleted', service: 'Fixture', title: 'Deleted requester', requestedBy: 'deleted', status: 'available'}]));
  await checkNotifications(0);
  assert.deepEqual(messages.map(message => message.to).sort(), ['a@example.com', 'b@example.com', 'owner@example.com']);
  assert.equal(messages.find(message => message.to === 'owner@example.com').subject, 'Request owner is ready');
  await checkNotifications(1);
  assert.equal(messages.length, 3);

  const requests = ['a', 'b'].map(user => ({id: `season-${user}`, service: 'TV', arrId: 10, title: 'Example Series', requestedSeason: 2, requestedBy: user, status: 'accepted'}));
  writeRequests(requests);
  queue = Array.from({length: 100}, (_, i) => ({seriesId: 99, episodeId: i + 1000, seasonNumber: 1, status: 'failed'}));
  queue.push(...[1, 2, 2, 3].map(episodeId => ({seriesId: 10, episodeId, seasonNumber: 2, status: 'failed'})), {seriesId: 10, episodeId: 4, seasonNumber: 3, status: 'failed'});
  await checkNotifications(10);
  assert.equal(messages.length, 3, 'TV failure email must wait for batching');
  await checkNotifications(300010);
  assert.equal(messages.length, 6);
  assert.deepEqual(messages.slice(3).map(message => message.to).sort(), ['a@example.com', 'b@example.com', 'owner@example.com']);
  assert.ok(messages.slice(3).every(message => /3 episodes failed/.test(message.text)));
  assert.ok(pageReads > 4, 'queue pagination must include failures after the first page');
  await checkNotifications(600010);
  assert.equal(messages.length, 6);

  queue = [];
  await checkNotifications(900010);
  assert.deepEqual(messages.slice(6).map(message => message.to).sort(), ['a@example.com', 'b@example.com']);
  queue = [{seriesId: 10, episodeId: 1, seasonNumber: 2, status: 'failed'}];
  await checkNotifications(1200010);
  await checkNotifications(1500010);
  assert.equal(messages.length, 8, 'later ARR activity must not revive completed Provisionarr requests');
});
