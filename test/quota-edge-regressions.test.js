const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const test = require('node:test');
const {createQuotaStore} = require('../lib/request-quotas');

function passwordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {salt, hash:crypto.scryptSync(password, salt, 64).toString('hex')};
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { const response = await fetch(url); if (response.ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`Test server did not become ready: ${url}`);
}

async function startFixture(t, extraEnv = {}, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-quota-edge-'));
  const password = 'test-password-123';
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify([
    {id:'owner', username:'owner', displayName:'Owner', role:'owner', ...passwordRecord(password), preferences:{}},
    {id:'user', username:'user', displayName:'User', role:'user', ...passwordRecord(password), preferences:{}}
  ]));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
  const port = await unusedPort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {env:{...process.env, PORT:String(port), PROVISIONARR_LISTEN_HOST:'127.0.0.1', PROVISIONARR_CONFIG_ROOT:root, PROVISIONARR_REQUEST_LOG:path.join(root, 'requests.json'), PROVISIONARR_USERS_FILE:path.join(root, 'users.json'), PROVISIONARR_SETTINGS_FILE:path.join(root, 'settings.json'), PROVISIONARR_ADMIN_FILE:path.join(root, 'admin.json'), PROVISIONARR_AUDIT_FILE:path.join(root, 'audit.jsonl'), PROVISIONARR_SESSION_FILE:path.join(root, 'sessions.json'), ...extraEnv}, stdio:'ignore'});
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/api/bootstrap`);
  t.after(async () => { if (child.exitCode === null) child.kill(); await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve)); fs.rmSync(root, {recursive:true, force:true}); });
  return {base};
}

async function login(base, username) {
  const response = await fetch(`${base}/api/auth/login`, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({username, password:'test-password-123'})});
  assert.equal(response.status, 200);
  const payload = await response.json();
  return {cookie:response.headers.get('set-cookie').split(';')[0], csrf:payload.csrf};
}

test('allowance decisions reject fractional or nonnumeric approvals and preserve the pending request', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-quota-decision-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const store = createQuotaStore({file:path.join(root, 'quotas.json')});
  const allowance = store.requestAllowance({userId:'user', requestedItems:2, reason:'Need two', windows:['hourly']}).request;
  const input = approvedItems => ({requestId:allowance.id, ownerId:'owner', revision:1, decision:'approve', approvedItems, windows:['hourly'], expiresAt:new Date(Date.now() + 60 * 60 * 1000).toISOString(), signature:`approval-${String(approvedItems)}`});
  for (const value of [0.5, 'not-a-number', 3]) assert.throws(() => store.decideAllowance(input(value)), error => error?.statusCode === 400 && error?.code === 'ALLOWANCE_APPROVAL_INVALID');
  assert.equal(store.getAllowanceRequest(allowance.id).state, 'pending');
  assert.equal(store.load().grants.length, 0);
});

test('a changed owner-decision replay cannot create another grant', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-quota-replay-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const store = createQuotaStore({file:path.join(root, 'quotas.json')});
  const allowance = store.requestAllowance({userId:'user', requestedItems:2, reason:'Need two', windows:['hourly']}).request;
  const first = {requestId:allowance.id, ownerId:'owner', revision:1, decision:'approve', approvedItems:1, windows:['hourly'], expiresAt:new Date(Date.now() + 60 * 60 * 1000).toISOString(), signature:'first'};
  assert.equal(store.decideAllowance(first).request.state, 'partially_approved');
  assert.throws(() => store.decideAllowance({...first, approvedItems:2, signature:'changed'}), error => error?.statusCode === 409 && error?.code === 'ALLOWANCE_ALREADY_DECIDED');
  assert.equal(store.load().grants.length, 1);
  assert.equal(store.load().grants[0].totalItems, 1);
});

test('the per-user active lock holds concurrent excess work without another rolling charge', async t => {
  const radarrPort = await unusedPort();
  let mutations = 0;
  const radarr = require('node:http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    const target = new URL(request.url, 'http://fixture');
    if (target.pathname === '/api/v3/movie/lookup') {
      const title = target.searchParams.get('term');
      return response.end(JSON.stringify([{title, year:2026, tmdbId:title.includes('Second') ? 202 : 101}]));
    }
    if (target.pathname === '/api/v3/movie' && request.method === 'GET') return response.end('[]');
    if (target.pathname === '/api/v3/queue') return response.end('{"records":[]}');
    if (target.pathname === '/api/v3/rootfolder') return response.end('[{"path":"/movies"}]');
    if (target.pathname === '/api/v3/qualityprofile') return response.end('[{"id":1,"name":"Any"}]');
    if (target.pathname === '/api/v3/movie' && request.method === 'POST') { mutations += 1; response.statusCode = 201; return response.end(`{"id":${mutations}}`); }
    return response.end('[]');
  });
  await new Promise(resolve => radarr.listen(radarrPort, '127.0.0.1', resolve));
  t.after(() => radarr.close());
  const fixture = await startFixture(t, {RADARR_URL:`http://127.0.0.1:${radarrPort}`}, {pauseRequestsWhenStorageLow:false, userAutoApprove:true, userActiveRequestLimit:1, userRequestLimitHourly:2, userRequestLimit12Hours:null, userRequestLimit24Hours:null});
  const user = await login(fixture.base, 'user');
  const searches = await Promise.all(['First Movie', 'Second Movie'].map(async query => (await (await fetch(`${fixture.base}/api/search?q=${encodeURIComponent(query)}`, {headers:{cookie:user.cookie}})).json()).results[0]));
  const headers = {'content-type':'application/json', cookie:user.cookie, 'x-csrf-token':user.csrf};
  const responses = await Promise.all(searches.map(item => fetch(`${fixture.base}/api/requests`, {method:'POST', headers, body:JSON.stringify({mediaRef:item.mediaRef})})));
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 202]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(results.filter(result => result.holdReason === 'allotment_reached').length, 1);
  assert.equal(mutations, 1);
  const quota = await (await fetch(`${fixture.base}/api/quota`, {headers:{cookie:user.cookie}})).json();
  assert.equal(quota.usage.windows.hourly.used, 1);
  assert.equal(quota.usage.windows.hourly.remaining, 1);
});
