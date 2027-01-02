const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { fixture, listen } = require('./data-fixture');

async function queue(t, options = {}) {
  const writes = [];
  const tv = { id: 7, episodeId: 45, title: 'Test season', downloadId: 'season', status: 'failed' };
  const movie = { id: 8, movieId: 12, title: 'Test movie', downloadId: 'film', status: 'failed' };
  const releases = [tv, { ...tv, id: 9, episodeId: 42, downloadId: 'SEASON' }];
  const torrents = [
    { hash: 'a'.repeat(40), category: 'radarr', name: 'Untracked', progress: 0.5, state: 'downloading' },
  ];
  const service = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://fixture.invalid');
    const json = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'GET') {
      if (pathname === '/sonarr/api/v3/queue') return json({ records: releases });
      if (pathname === '/radarr/api/v3/queue') return json({ records: [movie] });
      if (pathname === '/api/v2/torrents/info') return json(torrents);
      return json({}, 404);
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const data = !raw
      ? Object.fromEntries(searchParams)
      : pathname.startsWith('/api/v2/')
        ? Object.fromEntries(new URLSearchParams(raw))
        : JSON.parse(raw);
    writes.push([req.method, pathname, data]);
    if (req.method === 'DELETE') {
      options.started?.resolve();
      if (writes.length === 1) await options.wait;
      return json({}, options.deleteStatus);
    }
    return json({ id: 1 }, options.searchStatus);
  });
  const url = await listen(service);
  t.after(() => {
    service.closeAllConnections();
    service.close();
  });
  const { base, request, file } = await fixture(t, {
    SONARR_URL: `${url}/sonarr`,
    RADARR_URL: `${url}/radarr`,
    SONARR_API_KEY: 'test-sonarr',
    RADARR_API_KEY: 'test-radarr',
    PROVISIONARR_QBIT_URL: url,
    PROVISIONARR_DOWNLOADS_READ_ONLY: String(Boolean(options.readOnly)),
  });
  const post = (path, body = {}, csrf = 'fixture') =>
    fetch(`${base}/api/${path}`, {
      method: 'POST',
      headers: { cookie: 'arr_session=fixture', 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  async function propose(downloadId, action) {
    const result = await post('proposals', { downloadId, action });
    const payload = await result.json();
    assert.equal(result.status, 201, payload.error);
    assert.equal(payload.proposal.confirmationRequired, true);
    return payload.proposal;
  }
  const confirm = (proposal, csrf) => post(`proposals/${proposal.id}/confirm`, {}, csrf);
  const audit = () =>
    fs
      .readFileSync(file('audit.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).action);
  return { writes, tv, movie, torrents, request, file, post, propose, confirm, audit };
}

const removal = { removeFromClient: 'true', skipRedownload: 'true', blocklist: 'false' };
const reject = { ...removal, blocklist: 'true' };

test('only a confirmed owner action can delete a release, without blocklisting or searching', async (t) => {
  const { writes, propose, confirm, post, audit } = await queue(t);
  for (const action of ['delete', 'refetch']) {
    assert.equal((await post(`downloads/radarr-8/${action}`)).status, 400);
  }
  const proposal = await propose('radarr-8', 'delete');
  assert.equal(proposal.type, 'delete_release');
  assert.match(proposal.warning, /downloaded files/i);
  assert.equal((await confirm(proposal, 'invalid')).status, 403);
  assert.deepEqual(writes, []);
  const result = await confirm(proposal);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).ok, true);
  assert.equal((await confirm(proposal)).status, 400);
  assert.deepEqual(writes, [['DELETE', '/radarr/api/v3/queue/8', removal]]);
  assert.deepEqual(audit(), ['release_deletion_confirmed', 'release_deleted']);
});

test('cancelling a proposal prevents later confirmation', async (t) => {
  const { writes, post, propose, confirm } = await queue(t);
  const proposal = await propose('radarr-8', 'refetch');
  assert.equal((await post(`proposals/${proposal.id}/cancel`)).status, 200);
  assert.equal((await confirm(proposal)).status, 400);
  assert.deepEqual(writes, []);
});

test('replacement blocklists once and searches only episodes in the selected release', async (t) => {
  const { writes, propose, confirm } = await queue(t);
  const proposal = await propose('sonarr-7', 'refetch');
  assert.match(proposal.warning, /2 queue entries/);
  assert.deepEqual(writes, []);
  assert.equal((await (await confirm(proposal)).json()).ok, true);
  assert.deepEqual(writes, [
    ['DELETE', '/sonarr/api/v3/queue/7', reject],
    ['POST', '/sonarr/api/v3/command', { name: 'EpisodeSearch', episodeIds: [42, 45] }],
  ]);
});

test('a failed replacement search reports partial success and cannot replay the deletion', async (t) => {
  const { writes, propose, confirm, audit } = await queue(t, { searchStatus: 503 });
  const proposal = await propose('radarr-8', 'refetch');
  const result = await (await confirm(proposal)).json();
  assert.equal(result.ok, false);
  assert.equal(result.removed, true);
  assert.match(result.message, /unconfirmed/i);
  assert.equal((await confirm(proposal)).status, 400);
  assert.deepEqual(writes, [
    ['DELETE', '/radarr/api/v3/queue/8', reject],
    ['POST', '/radarr/api/v3/command', { name: 'MoviesSearch', movieIds: [12] }],
  ]);
  assert.equal(audit().at(-1), 'release_removed_search_unconfirmed');
});

test('a failed delete never starts a replacement search', async (t) => {
  const { writes, propose, confirm } = await queue(t, { deleteStatus: 500 });
  assert.equal((await confirm(await propose('radarr-8', 'refetch'))).status, 400);
  assert.deepEqual(writes, [['DELETE', '/radarr/api/v3/queue/8', reject]]);
});

test('stale queue IDs, changed targets and imports invalidate a proposal', async (t) => {
  const { writes, propose, confirm, movie, tv } = await queue(t);
  const old = await propose('radarr-8', 'delete');
  movie.downloadId = 'other';
  assert.equal((await confirm(old)).status, 400);
  const replacement = await propose('sonarr-7', 'refetch');
  tv.episodeId = 50;
  assert.equal((await confirm(replacement)).status, 400);
  const importing = await propose('sonarr-7', 'delete');
  tv.trackedDownloadState = 'importing';
  assert.equal((await confirm(importing)).status, 400);
  const imported = await propose('radarr-8', 'delete');
  movie.trackedDownloadState = 'imported';
  assert.equal((await confirm(imported)).status, 400);
  assert.deepEqual(writes, []);
});

test('a second confirmation for another episode in the same release cannot race a removal', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const { writes, propose, confirm } = await queue(t, { started, wait: release.promise });
  const first = await propose('sonarr-7', 'delete');
  const second = await propose('sonarr-9', 'refetch');
  const inFlight = confirm(first);
  try {
    await Promise.race([
      started.promise,
      inFlight.then(() => assert.fail('deletion did not reach the queue')),
    ]);
    assert.equal((await confirm(second)).status, 400);
  } finally {
    release.resolve();
    assert.equal((await inFlight).status, 201);
  }
  assert.deepEqual(writes, [['DELETE', '/sonarr/api/v3/queue/7', removal]]);
});

test('ownership, CSRF and the ability to record an audit entry are checked before removal', async (t) => {
  const { writes, request, file, propose, confirm, post } = await queue(t);
  const body = { downloadId: 'radarr-8', action: 'delete' };
  assert.equal((await post('proposals', body, 'wrong')).status, 403);
  const proposal = await propose(body.downloadId, body.action);
  fs.writeFileSync(file('users.json'), JSON.stringify([{ id: 'one', role: 'user' }]));
  assert.equal((await request('downloads')).status, 403);
  assert.equal((await post('proposals', body)).status, 403);
  assert.ok([400, 403].includes((await confirm(proposal)).status));
  fs.writeFileSync(file('users.json'), JSON.stringify([{ id: 'one', role: 'owner' }]));
  fs.mkdirSync(file('audit.jsonl'));
  const failed = await confirm(await propose(body.downloadId, body.action));
  assert.match((await failed.json()).error, /audit/i);
  assert.deepEqual(writes, []);
});

test('read-only mode allows inspection but blocks recheck, deletion and replacement', async (t) => {
  const { writes, request, post } = await queue(t, { readOnly: true });
  const snapshot = await (await request('downloads')).json();
  assert.equal(snapshot.readOnly, true);
  assert.ok(snapshot.rows.length);
  const client = snapshot.rows.find((x) => x.serviceId === 'qbit');
  assert.equal((await post(`downloads/${client.id}/recheck`)).status, 400);
  for (const action of ['delete', 'refetch']) {
    const response = await post('proposals', { downloadId: 'radarr-8', action });
    assert.match((await response.json()).error, /disabled/);
  }
  assert.deepEqual(writes, []);
});

test('a client-only release allows confirmed deletion of that hash only', async (t) => {
  const { writes, request, propose, confirm, torrents, post } = await queue(t);
  const client = (await (await request('downloads')).json()).rows.find((x) => x.serviceId === 'qbit');
  assert.equal((await post('proposals', { downloadId: client.id, action: 'refetch' })).status, 400);
  const proposal = await propose(client.id, 'delete');
  assert.deepEqual(writes, []);
  assert.equal((await confirm(proposal)).status, 201);
  assert.deepEqual(writes, [
    ['POST', '/api/v2/torrents/delete', { hashes: torrents[0].hash, deleteFiles: 'true' }],
  ]);
});

test('old confirmations for the same release expire even if the client queue is slow to update', async (t) => {
  const { propose, confirm, writes } = await queue(t);
  const first = await propose('sonarr-7', 'delete');
  const other = await propose('sonarr-9', 'refetch');
  assert.equal((await confirm(first)).status, 201);
  assert.equal((await confirm(other)).status, 400);
  assert.equal(writes.length, 1);
});
