const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {createAdminAlerts, webhookUrl, sendWebhook} = require('../lib/admin-alerts');

const endpoint = 'http://127.0.0.1:8123/api/webhook/' + 'a'.repeat(64);
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-alerts-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const endpointFile = path.join(root, 'endpoint');
  const stateFile = path.join(root, 'state.json');
  fs.writeFileSync(endpointFile, endpoint, {mode: 0o600});
  return {endpointFile, stateFile, report: () => {}};
}
const failed = {service: 'Fixture', arrId: 1, title: 'PRIVATE TITLE', requestedBy: 'PRIVATE USER', status: 'failed'};

test('failure and storage edges persist without media details or ordinary-user alerts', async t => {
  const options = fixture(t), sent = [];
  let check = createAdminAlerts({...options, send: async (url, event) => sent.push({...event})});
  await check({requests: [failed], disk: {low: true, path: '/private/media'}});
  assert.deepEqual(sent.map(x => x.type), ['request_failed', 'storage_low']);
  await check({requests: [failed], disk: {low: true}});
  check = createAdminAlerts({...options, send: async (url, event) => sent.push({...event})});
  await check({requests: [failed], disk: {low: true}});
  assert.equal(sent.length, 2);
  await check({requests: [{...failed, status: 'available'}], disk: {low: false}});
  assert.equal(sent.length, 2);
  await check({requests: [failed], disk: {low: true}});
  assert.equal(sent.length, 4);
  const state = fs.readFileSync(options.stateFile, 'utf8');
  assert.doesNotMatch(state, /PRIVATE|private\/media|webhook/);
  assert.equal(fs.statSync(options.stateFile).mode & 0o777, 0o600);
});

test('a failed delivery retries the same ID across restart with backoff and bounded aggregation', async t => {
  const options = fixture(t), attempts = [];
  let clock = 0;
  const send = async (url, event) => {attempts.push(event.event_id); if (attempts.length === 1) throw new Error(endpoint);};
  let check = createAdminAlerts({...options, now: () => clock, send});
  await check({requests: [failed]});
  check = createAdminAlerts({...options, now: () => clock, send});
  await check({requests: [failed, {...failed, arrId: 2}]});
  assert.equal(attempts.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(options.stateFile)).queue.length, 1);
  clock = 60000;
  await check();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(JSON.parse(fs.readFileSync(options.stateFile)).queue.length, 0);
});

test('storage works when request history is unavailable and concurrent runs do not duplicate', async t => {
  const options = fixture(t), sent = [];
  let unblock;
  const check = createAdminAlerts({...options, send: async (url, event) => {sent.push(event.type); await new Promise(resolve => {unblock = resolve;});}});
  const pending = check({requests: null, disk: {low: true}});
  await check({requests: null, disk: {low: true}});
  unblock();
  await pending;
  assert.deepEqual(sent, ['storage_low']);
});

test('disabled configuration, insecure files and corrupt state fail closed without secrets in logs', async t => {
  const options = fixture(t), logs = [];
  let sends = 0;
  const send = async () => sends++;
  await createAdminAlerts({...options, endpointFile: undefined, send})({requests: [failed]});
  assert.equal(fs.existsSync(options.stateFile), false);
  fs.chmodSync(options.endpointFile, 0o644);
  await createAdminAlerts({...options, send, report: m => logs.push(m)})({requests: [failed]});
  fs.chmodSync(options.endpointFile, 0o600);
  fs.writeFileSync(options.stateFile, '{bad');
  await createAdminAlerts({...options, send, report: m => logs.push(m)})({requests: [failed]});
  assert.equal(sends, 0);
  assert.equal(logs.length, 2);
  assert.ok(logs.every(message => !message.includes(endpoint)));
});

test('endpoint validation rejects public destinations, credentials and alternate paths', () => {
  assert.equal(webhookUrl(endpoint).hostname, '127.0.0.1');
  for (const value of [endpoint.replace('127.0.0.1', 'example.com'), endpoint.replace('127.0.0.1', '8.8.8.8'), endpoint.replace('http://', 'http://user:password@'), endpoint + '?token=secret', endpoint.replace('/api/webhook/', '/api/services/'), 'not a URL']) assert.throws(() => webhookUrl(value));
});

test('HTTP sender sends only the allowlisted payload and refuses redirects or failed responses', async t => {
  const bodies = [];
  let status = 200;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {bodies.push(JSON.parse(body)); res.writeHead(status, {location: 'http://example.com'}); res.end();});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const target = webhookUrl(endpoint.replace(':8123', ':' + server.address().port));
  const event = {type: 'request_failed', event_id: 'b'.repeat(32), title: 'SECRET', attempts: 9};
  await sendWebhook(target, event);
  assert.deepEqual(bodies[0], {version: 1, type: 'request_failed', event_id: 'b'.repeat(32)});
  status = 302;
  await assert.rejects(sendWebhook(target, event));
  status = 500;
  await assert.rejects(sendWebhook(target, event));
  assert.equal(bodies.length, 3);
});
