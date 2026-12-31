const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`Provisionarr did not become ready at ${url}`);
}

function json(response, status, body) {
  response.writeHead(status, {'content-type':'application/json'});
  response.end(JSON.stringify(body));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (error) { reject(error); } });
    request.on('error', reject);
  });
}

function arrFixture(kind) {
  const state = {movies:[], writes:[]};
  const server = http.createServer(async (request, response) => {
    const route = new URL(request.url, 'http://fixture.invalid').pathname;
    if (String(request.headers['x-api-key'] || '') !== `fixture-${kind}-key`) return json(response, 401, {error:'unauthorized'});
    if (route === '/api/v3/system/status') return json(response, 200, {appName:kind, version:'fixture-1'});
    if (route === '/api/v3/health') return json(response, 200, []);
    if (route === '/api/v3/rootfolder') return json(response, 200, [{id:1, path:kind === 'sonarr' ? '/tv' : '/movies', accessible:true}]);
    if (route === '/api/v3/qualityprofile') return json(response, 200, [{id:1, name:'Fixture'}]);
    if (route === '/api/v3/downloadclient') return json(response, 200, [{id:1, name:'Fixture client', enable:true}]);
    if (route === '/api/v3/downloadclient/testall' && request.method === 'POST') return json(response, 200, [{isValid:true}]);
    if (route === '/api/v3/queue') return json(response, 200, {page:1, pageSize:250, totalRecords:0, records:[]});
    if (route === '/api/v3/series/lookup') return json(response, 200, []);
    if (route === '/api/v3/series') return json(response, 200, []);
    if (route === '/api/v3/movie/lookup') return json(response, 200, [{id:900, tmdbId:9001, title:'Fixture Movie', year:2025, monitored:false, hasFile:false}]);
    if (route === '/api/v3/movie' && request.method === 'GET') return json(response, 200, state.movies);
    if (route === '/api/v3/movie' && request.method === 'POST') {
      const body = await readJson(request);
      const movie = {...body, id:42, hasFile:false};
      state.movies.push(movie);
      state.writes.push({method:'POST', route, title:body.title});
      return json(response, 201, movie);
    }
    return json(response, 404, {error:'not found'});
  });
  server.state = state;
  return server;
}

function prowlarrFixture() {
  return http.createServer((request, response) => {
    const route = new URL(request.url, 'http://fixture.invalid').pathname;
    if (String(request.headers['x-api-key'] || '') !== 'fixture-prowlarr-key') return json(response, 401, {error:'unauthorized'});
    if (route === '/api/v1/system/status') return json(response, 200, {appName:'Prowlarr', version:'fixture-1'});
    if (route === '/api/v1/health') return json(response, 200, []);
    if (route === '/api/v1/indexer') return json(response, 200, [{id:1, name:'Fixture indexer', enable:true, protocol:'torrent'}]);
    return json(response, 404, {error:'not found'});
  });
}

function qbittorrentFixture() {
  return http.createServer((request, response) => {
    const route = new URL(request.url, 'http://fixture.invalid').pathname;
    if (route === '/api/v2/auth/login' && request.method === 'POST') {
      response.setHeader('set-cookie', 'SID=fixture-session; HttpOnly');
      response.end('Ok.');
      return;
    }
    if (!String(request.headers.cookie || '').includes('SID=fixture-session')) {
      response.statusCode = 403;
      response.end('Forbidden');
      return;
    }
    if (route === '/api/v2/transfer/info') return json(response, 200, {connection_status:'connected', dl_info_speed:0, up_info_speed:0});
    if (route === '/api/v2/app/version') return response.end('v5.0.0');
    if (route === '/api/v2/app/preferences') return json(response, 200, {save_path:'/downloads'});
    if (route === '/api/v2/torrents/info') return json(response, 200, []);
    return json(response, 404, {error:'not found'});
  });
}

function cookie(response) {
  return response.headers.get('set-cookie')?.split(';')[0] || '';
}

async function api(base, route, options = {}) {
  const response = await fetch(base + route, {
    method:options.method || 'GET',
    headers:{accept:'application/json', ...(options.cookie ? {cookie:options.cookie} : {}), ...(options.csrf ? {'x-csrf-token':options.csrf} : {}), ...(options.body === undefined ? {} : {'content-type':'application/json'})},
    body:options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  let body = {};
  try { body = await response.json(); } catch {}
  return {response, body};
}

async function login(base, username, password) {
  const result = await api(base, '/api/auth/login', {method:'POST', body:{username, password}});
  assert.equal(result.response.status, 200);
  return {cookie:cookie(result.response), csrf:result.body.csrf};
}

test('community first run proves core, optional integrations, persistence, and rollback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-community-'));
  const backup = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-community-backup-'));
  const [appPort, sonarrPort, radarrPort, prowlarrPort, qbitPort] = await Promise.all(Array.from({length:5}, unusedPort));
  const sonarr = arrFixture('sonarr');
  const radarr = arrFixture('radarr');
  const prowlarr = prowlarrFixture();
  const qbit = qbittorrentFixture();
  await Promise.all([
    new Promise(resolve => sonarr.listen(sonarrPort, '127.0.0.1', resolve)),
    new Promise(resolve => radarr.listen(radarrPort, '127.0.0.1', resolve))
  ]);

  const base = `http://127.0.0.1:${appPort}`;
  const commonEnv = {
    ...process.env,
    PORT:String(appPort),
    PROVISIONARR_LISTEN_HOST:'127.0.0.1',
    PROVISIONARR_SECURE_COOKIES:'false',
    PROVISIONARR_CONFIG_ROOT:root,
    PROVISIONARR_MEDIA_ROOT:root,
    // The fixture must not depend on the developer host having 50 GB free.
    PROVISIONARR_MIN_FREE_GB:"1",
    PROVISIONARR_MIN_FREE_PERCENT:"1",
    PROVISIONARR_REQUEST_LOG:path.join(root, 'requests.json'),
    PROVISIONARR_USERS_FILE:path.join(root, 'users.json'),
    PROVISIONARR_SETTINGS_FILE:path.join(root, 'settings.json'),
    PROVISIONARR_ADMIN_FILE:path.join(root, 'admin.json'),
    PROVISIONARR_AUDIT_FILE:path.join(root, 'audit.jsonl'),
    PROVISIONARR_SESSION_FILE:path.join(root, 'sessions.json'),
    PROVISIONARR_QUOTA_FILE:path.join(root, 'request-quotas.json'),
    SONARR_URL:`http://127.0.0.1:${sonarrPort}`,
    SONARR_API_KEY:'fixture-sonarr-key',
    RADARR_URL:`http://127.0.0.1:${radarrPort}`,
    RADARR_API_KEY:'fixture-radarr-key',
    PROWLARR_URL:'',
    PROWLARR_API_KEY:'',
    PROVISIONARR_QBIT_URL:'',
    PROVISIONARR_QBIT_USERNAME:'',
    PROVISIONARR_QBIT_PASSWORD:''
  };
  let child;
  const start = async optional => {
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env:{...commonEnv, ...(optional ? {PROWLARR_URL:`http://127.0.0.1:${prowlarrPort}`, PROWLARR_API_KEY:'fixture-prowlarr-key', PROVISIONARR_QBIT_URL:`http://127.0.0.1:${qbitPort}`, PROVISIONARR_QBIT_USERNAME:'fixture-user', PROVISIONARR_QBIT_PASSWORD:'fixture-password'} : {})},
      stdio:'ignore'
    });
    await waitFor(`${base}/api/bootstrap`);
  };
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
  };
  t.after(async () => {
    await stop();
    await Promise.all([sonarr, radarr, prowlarr, qbit].map(server => new Promise(resolve => server.listening ? server.close(resolve) : resolve())));
    fs.rmSync(root, {recursive:true, force:true});
    fs.rmSync(backup, {recursive:true, force:true});
  });

  await start(false);
  const initial = await api(base, '/api/bootstrap');
  assert.equal(initial.body.adminConfigured, false);
  const setupTokenFile = path.join(root, 'setup-token.txt');
  const setupToken = fs.readFileSync(setupTokenFile, 'utf8').trim();
  const setup = await api(base, '/api/admin/setup', {method:'POST', body:{setupToken, username:'owner', displayName:'Fixture Owner', password:'fixture-owner-password'}});
  assert.equal(setup.response.status, 201);
  assert.equal(fs.existsSync(setupTokenFile), false);
  const owner = {cookie:cookie(setup.response), csrf:setup.body.csrf};
  const created = await api(base, '/api/admin/users', {...owner, method:'POST', body:{username:'tester', displayName:'Fixture Tester', password:'fixture-user-password'}});
  assert.equal(created.response.status, 201);

  const user = await login(base, 'tester', 'fixture-user-password');
  const search = await api(base, '/api/search?q=Fixture%20Movie&type=movie', user);
  assert.equal(search.response.status, 200);
  assert.equal(search.body.results[0].title, 'Fixture Movie');
  const request = await api(base, '/api/requests', {...user, method:'POST', body:{mediaRef:search.body.results[0].mediaRef}});
  assert.equal(request.response.status, 201);
  assert.equal(request.body.accepted, true);
  assert.equal(radarr.state.writes.length, 1);
  const history = await api(base, '/api/requests', user);
  assert.equal(history.response.status, 200);
  assert.equal(history.body.requests[0].title, 'Fixture Movie');

  const coreOnly = await api(base, '/api/integration', owner);
  assert.equal(coreOnly.response.status, 200);
  assert.equal(coreOnly.body.services.find(service => service.id === 'sonarr').ok, true);
  assert.equal(coreOnly.body.services.find(service => service.id === 'radarr').ok, true);
  assert.equal(coreOnly.body.services.find(service => service.id === 'prowlarr').ok, false);
  assert.equal(coreOnly.body.qbittorrent.connected, false);
  const inventory = await api(base, '/api/admin/orchestration/inventory', owner);
  assert.equal(inventory.response.status, 200);
  assert.equal(inventory.body.connections.find(service => service.id === 'qbittorrent').url, '');
  const downloads = await api(base, '/api/downloads', owner);
  assert.equal(downloads.response.status, 200);
  assert.equal(downloads.body.connected, false);

  await stop();
  await Promise.all([
    new Promise(resolve => prowlarr.listen(prowlarrPort, '127.0.0.1', resolve)),
    new Promise(resolve => qbit.listen(qbitPort, '127.0.0.1', resolve))
  ]);
  await start(true);
  const persisted = await api(base, '/api/bootstrap', user);
  assert.equal(persisted.body.authenticated, true);
  assert.equal(persisted.body.user.username, 'tester');
  const ownerAfterRestart = await login(base, 'owner', 'fixture-owner-password');
  const complete = await api(base, '/api/integration', ownerAfterRestart);
  assert.equal(complete.body.services.find(service => service.id === 'prowlarr').ok, true);
  assert.equal(complete.body.indexers[0].name, 'Fixture indexer');
  assert.equal(complete.body.qbittorrent.connected, true);

  await stop();
  fs.cpSync(root, backup, {recursive:true});
  await start(true);
  const ownerBeforeRollback = await login(base, 'owner', 'fixture-owner-password');
  const changed = await api(base, '/api/admin/settings', {...ownerBeforeRollback, method:'PUT', body:{appName:'Temporary Fixture Name'}});
  assert.equal(changed.response.status, 200);
  await stop();
  fs.rmSync(root, {recursive:true, force:true});
  fs.cpSync(backup, root, {recursive:true});
  await start(true);
  const ownerAfterRollback = await login(base, 'owner', 'fixture-owner-password');
  const rolledBack = await api(base, '/api/bootstrap', ownerAfterRollback);
  assert.equal(rolledBack.body.appName, 'Provisionarr');
  const restoredHistory = await api(base, '/api/requests', ownerAfterRollback);
  assert.equal(restoredHistory.body.requests[0].title, 'Fixture Movie');
});
