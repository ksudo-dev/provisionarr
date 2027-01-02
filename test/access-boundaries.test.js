const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { fixture, listen } = require('./data-fixture');

test('access code requires a complete matching cookie or a supported header', async (t) => {
  const { request, base } = await fixture(t, { PROVISIONARR_ACCESS_CODE: 'demo /code' });
  for (const name of ['provisionarr_access', 'arr_home']) {
    const pair = name + '=demo%20%2Fcode';
    assert.equal((await request('bootstrap', 'GET', 'other=x; ' + pair)).status, 200);
    for (const cookie of ['x' + pair, pair + 'extra', 'other=' + pair, name + '=%']) {
      assert.equal((await request('bootstrap', 'GET', cookie)).status, 401);
    }
  }
  for (const name of ['x-arr-home-code', 'x-provisionarr-code']) {
    assert.equal((await fetch(base + '/api/bootstrap', { headers: { [name]: 'demo /code' } })).status, 200);
  }
});

test('CSRF and owner checks use the current account after session restore', async (t) => {
  const { request, file, base } = await fixture(t);
  const headers = { cookie: 'arr_session=fixture' };
  assert.equal((await fetch(base + '/api/admin/settings', { method: 'PUT', headers })).status, 403);
  fs.writeFileSync(file('users.json'), JSON.stringify([{ id: 'one', role: 'user' }]));
  const bootstrap = await (await request('bootstrap')).json();
  assert.equal(bootstrap.ownerAuthenticated, false);
  for (const route of [
    'admin/logs',
    'admin/users',
    'admin/diagnostics',
    'admin/quota/admissions',
    'downloads',
    'activity',
  ]) {
    assert.equal((await request(route)).status, 403, route);
  }
  assert.equal((await request('admin/settings', 'PUT')).status, 403);
  assert.equal((await request('admin/setup', 'POST')).status, 409);
  assert.equal((await request('auth/logout', 'POST')).status, 200);
  assert.equal((await request('admin/users')).status, 401);
  assert.equal((await (await request('bootstrap')).json()).authenticated, false);
});

test('search never returns ARR artwork with credentials or untrusted destinations', async (t) => {
  const posters = [
    'https://image.tmdb.org/good.jpg',
    'https://image.tmdb.org/a?apikey=fixture-private',
    'https://private.invalid/b',
  ];
  const arr = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify(
        req.url.includes('lookup')
          ? posters.map((remotePoster, i) => ({
              tmdbId: i + 1,
              title: 'Sample ' + i,
              remotePoster,
              year: 2024,
            }))
          : [],
      ),
    );
  });
  const address = await listen(arr);
  t.after(() => {
    arr.closeAllConnections();
    arr.close();
  });
  const { request } = await fixture(t, {
    RADARR_URL: address,
    SONARR_URL: address,
    RADARR_API_KEY: 'fixture-key',
    SONARR_API_KEY: 'fixture-key',
  });
  const response = await request('search?q=Sample&type=movie');
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /good\.jpg/);
  assert.doesNotMatch(text, /fixture-private|private\.invalid/);
});

test('Emby profile lookup cannot roll back concurrent account edits', async (t) => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const emby = http.createServer(async (req, res) => {
    started.resolve();
    await resume.promise;
    res.end(JSON.stringify([{ Id: 'profile' }]));
  });
  const address = await listen(emby);
  t.after(() => {
    resume.resolve();
    emby.closeAllConnections();
    emby.close();
  });
  const { file, base } = await fixture(t, {
    PROVISIONARR_EMBY_URL: address,
    PROVISIONARR_EMBY_API_KEY: 'fixture-key',
  });
  const mapping = fetch(base + '/api/admin/users/one', {
    method: 'PATCH',
    headers: { cookie: 'arr_session=fixture', 'x-csrf-token': 'fixture' },
    body: JSON.stringify({ embyUserId: 'profile' }),
    signal: AbortSignal.timeout(5000),
  });
  await Promise.race([started.promise, mapping.then(() => assert.fail('no profile lookup'))]);
  const users = JSON.parse(fs.readFileSync(file('users.json')));
  users[0].displayName = 'Edited';
  users.push({ id: 'two', role: 'user' });
  fs.writeFileSync(file('users.json'), JSON.stringify(users));
  resume.resolve();
  assert.equal((await mapping).status, 200);
  users[0].preferences = { embyUserId: 'profile' };
  assert.deepEqual(JSON.parse(fs.readFileSync(file('users.json'))), users);
});

test('failed session persistence keeps logout retryable until revocation is durable', async (t) => {
  const { file, request } = await fixture(t);
  const sessions = file('sessions.json');
  fs.renameSync(sessions, file('prior'));
  fs.mkdirSync(sessions);
  assert.equal((await request('auth/logout', 'POST')).status, 503);
  assert.equal((await (await request('bootstrap')).json()).authenticated, true);
  fs.rmdirSync(sessions);
  fs.renameSync(file('prior'), sessions);
  assert.equal((await request('auth/logout', 'POST')).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(sessions)), []);
  assert.equal((await request('admin/users')).status, 401);
});

test('logout preserves damaged session storage and succeeds after repair', async (t) => {
  const { file, request } = await fixture(t);
  const sessions = file('sessions.json'),
    original = fs.readFileSync(sessions),
    damaged = '{"private-marker":';
  fs.writeFileSync(sessions, damaged);
  assert.equal((await request('auth/logout', 'POST')).status, 503);
  assert.equal(fs.readFileSync(sessions, 'utf8'), damaged);
  fs.writeFileSync(sessions, original);
  assert.equal((await request('auth/logout', 'POST')).status, 200);
});

test('failed account persistence cannot delete that account’s passkey', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-delete-fault-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const users = path.join(root, 'users.json'),
    keys = path.join(root, 'passkeys.json'),
    marker = path.join(root, 'fault'),
    preload = path.join(root, 'preload.cjs');
  const accounts = [
    { id: 'one', role: 'owner' },
    { id: 'user', role: 'user' },
  ];
  fs.writeFileSync(users, JSON.stringify(accounts));
  const passkeys = JSON.stringify({
    version: 1,
    userHandles: { user: 'dXNlcg' },
    credentials: [
      {
        recordId: 'record',
        userId: 'user',
        id: 'Y3JlZA',
        publicKey: 'a2V5',
        counter: 0,
        deviceType: 'multiDevice',
        backedUp: true,
      },
    ],
  });
  fs.writeFileSync(keys, passkeys);
  fs.writeFileSync(
    preload,
    "const fs=require('node:fs'),rename=fs.renameSync;fs.renameSync=function(a,b){if(b===process.env.TEST_USERS_FILE&&fs.existsSync(process.env.TEST_FAULT)){const e=new Error('injected');e.code='EIO';throw e}return rename.apply(this,arguments)};",
  );
  const { request } = await fixture(t, {
    PROVISIONARR_USERS_FILE: users,
    PROVISIONARR_PASSKEYS_FILE: keys,
    PROVISIONARR_WEBAUTHN_ORIGIN: 'https://portal.example.test',
    PROVISIONARR_WEBAUTHN_RP_ID: 'portal.example.test',
    NODE_OPTIONS: `--require=${preload}`,
    TEST_USERS_FILE: users,
    TEST_FAULT: marker,
  });
  fs.writeFileSync(marker, '1');
  assert.notEqual((await request('admin/users/user', 'DELETE')).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(users)), accounts);
  assert.equal(fs.readFileSync(keys, 'utf8'), passkeys);
  fs.unlinkSync(marker);
  const damaged = '{"private-marker":';
  fs.writeFileSync(keys, damaged);
  assert.equal((await request('admin/users/user', 'DELETE')).status, 503);
  assert.deepEqual(JSON.parse(fs.readFileSync(users)), accounts);
  assert.equal(fs.readFileSync(keys, 'utf8'), damaged);
  fs.writeFileSync(keys, passkeys);
  assert.equal((await request('admin/users/user', 'DELETE')).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(keys)).credentials.length, 0);
});

test('passkey enrollment requires origin, session and CSRF and consumes failed challenges', async (t) => {
  const origin = 'https://portal.example.test';
  const { base, file, request } = await fixture(t, {
    PROVISIONARR_WEBAUTHN_ORIGIN: origin,
    PROVISIONARR_WEBAUTHN_RP_ID: 'portal.example.test',
  });
  fs.writeFileSync(file('users.json'), JSON.stringify([{ id: 'one', username: 'fixture', role: 'owner' }]));
  const headers = { origin, cookie: 'arr_session=fixture', 'x-csrf-token': 'fixture' };
  const send = (path, body = {}, auth = headers, method = 'POST') =>
    fetch(base + '/api/passkeys/' + path, {
      method,
      headers: auth,
      body: JSON.stringify(body),
    });
  for (const [auth, code] of [
    [{ origin }, 'LOGIN_REQUIRED'],
    [{ ...headers, origin: 'https://other.example.test' }, 'PASSKEY_ORIGIN_MISMATCH'],
    [{ origin, cookie: headers.cookie }, 'CSRF_INVALID'],
  ]) {
    const denied = await send('register/options', {}, auth);
    assert.equal((await denied.json()).code, code);
  }
  const options = await send('register/options');
  assert.equal(options.status, 200);
  const { challengeId } = await options.json();
  assert.ok(challengeId);
  const bad = { challengeId, response: {} };
  assert.equal((await (await send('register/verify', bad)).json()).code, 'PASSKEY_REGISTRATION_FAILED');
  assert.equal((await (await send('register/verify', bad)).json()).code, 'PASSKEY_REGISTRATION_EXPIRED');
  assert.deepEqual(await (await request('passkeys')).json(), { passkeys: [] });
  const absent = '00000000-0000-4000-8000-000000000000';
  const removal = await send(absent, { currentPassword: 'wrong' }, headers, 'DELETE');
  assert.equal((await removal.json()).code, 'FRESH_AUTH_REQUIRED');
  const flow = await send('authenticate/options', {}, { origin });
  assert.equal(flow.status, 200);
  const cookie = flow.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const result = await send(
    'authenticate/verify',
    { response: {} },
    { origin, cookie: cookie.split(';')[0] },
  );
  assert.equal(result.status, 401);
  assert.match(result.headers.get('set-cookie'), /Max-Age=0/);
  assert.doesNotMatch(await result.text(), /arr_session|csrf|credentialRecordId/);
});
