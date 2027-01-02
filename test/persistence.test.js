const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { fixture, listen, workspace } = require('./data-fixture');

for (const [name, invalid] of [
  ['settings.json', '[]'],
  ['users.json', '[{}]'],
  ['requests.json', '[null]'],
]) {
  test(name + ' rejects malformed JSON and invalid structure without rewriting on restart', (t) => {
    const { file, boot } = workspace(t);
    for (const text of ['{"private-marker":', invalid]) {
      fs.writeFileSync(file(name), text);
      for (let i = 0; i < 2; i++) {
        const result = boot();
        assert.equal(fs.readFileSync(file(name), 'utf8'), text);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /DATA_UNAVAILABLE/);
        assert.doesNotMatch(result.stderr, /private-marker/);
        assert.ok(!fs.existsSync(file('setup-token.txt')));
      }
    }
    fs.writeFileSync(file(name), name === 'settings.json' ? '{}' : '[]');
    assert.equal(boot().status, 0);
  });

  test(name + ' read failures stop bootstrap', (t) => {
    const { file, boot } = workspace(t);
    fs.mkdirSync(file(name));
    assert.match(boot().stderr, /DATA_UNAVAILABLE/);
    assert.ok(fs.statSync(file(name)).isDirectory());
    assert.ok(!fs.existsSync(file('setup-token.txt')));
  });
}

test('history merges completion without losing new rows, reviving cancellations or changing new scope', async (t) => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const arr = http.createServer(async (req, res) => {
    if (req.url === '/api/v3/movie') {
      started.resolve();
      await resume.promise;
    }
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify(req.url.includes('queue') ? { records: [] } : [{ id: 1, title: 'A', hasFile: true }]),
    );
  });
  const address = await listen(arr);
  t.after(() => {
    resume.resolve();
    arr.closeAllConnections();
    arr.close();
  });
  const { request, file } = await fixture(t, {
    RADARR_URL: address,
    SONARR_URL: address,
    RADARR_API_KEY: 'fixture-key',
    SONARR_API_KEY: 'fixture-key',
  });
  const saved = file('requests.json');
  const row = { service: 'Movies', title: 'A', arrId: 1, status: 'accepted' };
  fs.writeFileSync(
    saved,
    JSON.stringify([
      { ...row, id: 'a' },
      { ...row, id: 'b' },
      { id: 'cancel', status: 'pending_approval' },
    ]),
  );
  const reading = request('requests');
  await Promise.race([started.promise, reading.then(() => assert.fail('history skipped fixture'))]);
  assert.equal((await request('requests/cancel', 'DELETE')).status, 200);
  const rows = JSON.parse(fs.readFileSync(saved));
  rows[1].status = 'pending_approval';
  rows.unshift({ id: 'new', status: 'pending_approval' });
  fs.writeFileSync(saved, JSON.stringify(rows));
  resume.resolve();
  const response = await reading;
  assert.equal(response.status, 200);
  const latest = JSON.parse(fs.readFileSync(saved));
  assert.deepEqual(
    latest.map((x) => x.id),
    ['new', 'a', 'b'],
  );
  assert.ok(latest[1].completedAt);
  assert.deepEqual(latest[2], rows[2]);
  assert.deepEqual(
    (await response.json()).requests.map((x) => x.id),
    ['new', 'a', 'b'],
  );
});

test('history cap only evicts terminal rows, even when more than 500 are active', async (t) => {
  const { file, request } = await fixture(t);
  const active = Array.from({ length: 501 }, (_, i) => ({ id: String(i), status: 'accepted' }));
  const rows = [
    { id: 'cancel', status: 'pending_approval' },
    { id: 'done', completedAt: '2025-01-01' },
    ...active,
    { id: 'pending', status: 'pending_approval' },
    { id: 'held', status: 'failed', reconciliationRequired: true },
  ];
  fs.writeFileSync(file('requests.json'), JSON.stringify(rows));
  assert.equal((await request('requests/cancel', 'DELETE')).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(file('requests.json'))), rows.slice(2));
});

test('live read errors leave data untouched and the server recovers after repair', async (t) => {
  const { file, request } = await fixture(t);
  for (const [name, route] of [
    ['users.json', 'bootstrap'],
    ['requests.json', 'requests/x'],
  ]) {
    const original = name === 'users.json' ? '[{"id":"one","role":"owner"}]' : '[]';
    fs.writeFileSync(file(name), '{"marker":');
    const response = await request(route, name === 'users.json' ? 'GET' : 'DELETE');
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /marker/);
    assert.equal(fs.readFileSync(file(name), 'utf8'), '{"marker":');
    fs.writeFileSync(file(name), original);
    assert.equal((await request('bootstrap')).status, 200);
  }
});

test('damaged session storage stops startup without rewriting the original', (t) => {
  const { file, boot } = workspace(t);
  for (const text of ['{"private-marker":', '{"not":"a session array"}']) {
    fs.writeFileSync(file('sessions.json'), text);
    const result = boot();
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(file('sessions.json'), 'utf8'), text);
    assert.doesNotMatch(result.stderr, /private-marker/);
  }
});

test('marking notifications read cannot erase an unreadable email queue', async (t) => {
  const { file, request } = await fixture(t);
  const inbox = file('notification-state.json');
  for (const text of ['{"emailQueue":', '{"emailQueue":{}}']) {
    fs.writeFileSync(inbox, text);
    assert.equal((await request('notifications/read', 'POST')).status, 503);
    assert.equal(fs.readFileSync(inbox, 'utf8'), text);
  }
});
