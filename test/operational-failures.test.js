const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

function passwordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {salt, hash:crypto.scryptSync(password, salt, 64).toString('hex')};
}

async function unusedPort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.listen(0, '127.0.0.1', resolve).on('error', reject));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function waitFor(url, predicate = response => response.ok) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(url);
      if (predicate(response)) return response;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`Test server did not become ready: ${url}`);
}

async function startFixture(t, extraEnv = {}, initialSettings = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-operational-'));
  const password = 'test-password-123';
  const users = [
    {id:'owner', username:'owner', displayName:'System Administrator', role:'owner', ...passwordRecord(password), preferences:{}},
    {id:'user', username:'testarr', displayName:'Test User', role:'user', ...passwordRecord(password), preferences:{}}
  ];
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify(users));
  if (initialSettings) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(initialSettings));
  const port = await unusedPort();
  const env = {
    ...process.env,
    PORT:String(port),
    PROVISIONARR_LISTEN_HOST:'127.0.0.1',
    PROVISIONARR_CONFIG_ROOT:root,
    PROVISIONARR_REQUEST_LOG:path.join(root, 'requests.json'),
    PROVISIONARR_USERS_FILE:path.join(root, 'users.json'),
    PROVISIONARR_SETTINGS_FILE:path.join(root, 'settings.json'),
    PROVISIONARR_ADMIN_FILE:path.join(root, 'admin.json'),
    PROVISIONARR_AUDIT_FILE:path.join(root, 'audit.jsonl'),
    PROVISIONARR_SESSION_FILE:path.join(root, 'sessions.json'),
    ...extraEnv
  };
  const start = () => spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {env, stdio:'ignore'});
  let child = start();
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/api/bootstrap`);
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve));
    fs.rmSync(root, {recursive:true, force:true});
  });
  return {
    base,
    root,
    cookie: value => ({cookie:value}),
    restart: async signal => {
      child.kill(signal);
      await new Promise(resolve => child.once('exit', resolve));
      child = start();
      await waitFor(`${base}/api/bootstrap`);
    }
  };
}

async function login(base, username, password = 'test-password-123') {
  const response = await fetch(`${base}/api/auth/login`, {
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({username, password})
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie, 'login should issue a session cookie');
  return {cookie:cookie.split(';')[0], csrf:(await response.json()).csrf};
}

async function stalledBodyResponse(base) {
  const {hostname, port} = new URL(base);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(Number(port), hostname);
    let response = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Stalled request did not time out'));
    }, 8000);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write('POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{"username":"'));
    socket.on('data', chunk => { response += chunk; });
    socket.on('end', () => { clearTimeout(timer);resolve(response); });
    socket.on('error', error => {
      clearTimeout(timer);
      if (response) resolve(response);
      else reject(error);
    });
  });
}

test('unauthenticated bootstrap is safe and ordinary users cannot administer', async t => {
  const fixture = await startFixture(t);
  const bootstrap = await fetch(`${fixture.base}/api/bootstrap`);
  assert.equal(bootstrap.status, 200);
  assert.deepEqual((await bootstrap.json()), {
    appName:'Provisionarr',
    adminConfigured:true,
    authenticated:false,
    ownerAuthenticated:false,
    user:null,
    csrf:null
  });

  const session = await login(fixture.base, 'testarr');
  const userBootstrap = await (await fetch(`${fixture.base}/api/bootstrap`, {headers:{cookie:session.cookie}})).json();
  assert.equal(userBootstrap.authenticated, true);
  assert.equal(userBootstrap.ownerAuthenticated, false);
  assert.equal(userBootstrap.user.role, 'user');

  const admin = await fetch(`${fixture.base}/api/admin/overview`, {headers:{cookie:session.cookie}});
  assert.equal(admin.status, 403);
  assert.equal((await admin.json()).code, 'OWNER_REQUIRED');
});

test('owner settings remain available when ARR profile lookups are disconnected', async t => {
  const fixture = await startFixture(t, {
    SONARR_URL:'http://127.0.0.1:65534',
    RADARR_URL:'http://127.0.0.1:65534'
  });
  const owner = await login(fixture.base, 'owner');
  const response = await fetch(`${fixture.base}/api/admin/settings`, {headers:{cookie:owner.cookie}});
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.profiles, {tv:[], movies:[]});
});

test('malformed cookies, oversized bodies, and stalled bodies fail without destabilizing the server', async t => {
  const fixture = await startFixture(t, {PROVISIONARR_REQUEST_TIMEOUT_MS:'5000'});
  const malformed = await fetch(`${fixture.base}/api/bootstrap`, {headers:{cookie:'arr_session=%E0%A4%A'}});
  assert.equal(malformed.status, 200);
  assert.equal((await malformed.json()).authenticated, false);

  const oversized = await fetch(`${fixture.base}/api/auth/login`, {
    method:'POST',
    headers:{'content-type':'application/json'},
    body:'x'.repeat(70 * 1024)
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.headers.get('connection'), 'close');

  const stalled = await stalledBodyResponse(fixture.base);
  assert.match(stalled, /^HTTP\/1\.1 408 /);
  assert.match(stalled, /Connection: close/i);

  const healthy = await fetch(`${fixture.base}/api/bootstrap`);
  assert.equal(healthy.status, 200);
});

test('notifications are authenticated, user-scoped, and readable with CSRF', async t => {
  const fixture = await startFixture(t);
  const unauthenticated = await fetch(`${fixture.base}/api/notifications`);
  assert.equal(unauthenticated.status, 401);
  fs.writeFileSync(path.join(fixture.root, 'notification-state.json'), JSON.stringify({items:{},diskLow:false,notifications:[
    {id:'user-note',userId:'user',type:'available',title:'A User Title',message:'Ready.',href:'#/requests',createdAt:new Date().toISOString(),read:false},
    {id:'owner-note',userId:'owner',type:'failed',title:'An Owner Title',message:'Needs attention.',href:'#/status',createdAt:new Date().toISOString(),read:false}
  ]}));
  const session = await login(fixture.base, 'testarr');
  const inbox = await fetch(`${fixture.base}/api/notifications`, {headers:{cookie:session.cookie}});
  assert.equal(inbox.status, 200);
  assert.deepEqual((await inbox.json()).notifications.map(item => item.id), ['user-note']);
  const forbiddenRead = await fetch(`${fixture.base}/api/notifications/read`, {method:'POST',headers:{cookie:session.cookie,'content-type':'application/json'},body:JSON.stringify({all:true})});
  assert.equal(forbiddenRead.status, 403);
  const read = await fetch(`${fixture.base}/api/notifications/read`, {method:'POST',headers:{cookie:session.cookie,'content-type':'application/json','x-csrf-token':session.csrf},body:JSON.stringify({ids:['user-note']})});
  assert.equal(read.status, 200);
  assert.equal((await (await fetch(`${fixture.base}/api/notifications`, {headers:{cookie:session.cookie}})).json()).unread, 0);
});

test('audit records identify the actor and redact secret settings', async t => {
  const fixture = await startFixture(t);
  const owner = await login(fixture.base, 'owner');
  const update = await fetch(`${fixture.base}/api/admin/settings`, {
    method:'PUT',
    headers:{'content-type':'application/json', cookie:owner.cookie, 'x-csrf-token':owner.csrf},
    body:JSON.stringify({appName:'QA Provisionarr', smtpPass:'never-return-this'})
  });
  assert.equal(update.status, 200);
  const response = await fetch(`${fixture.base}/api/admin/logs`, {headers:{cookie:owner.cookie}});
  assert.equal(response.status, 200);
  const payload = await response.json();
  const settings = payload.entries.find(entry => entry.action === 'settings_updated');
  assert.equal(settings.actor, 'System Administrator');
  assert.equal(settings.fields.includes('appName'), true);
  assert.equal(settings.fields.includes('smtpPass'), false);
  assert.equal(JSON.stringify(payload).includes('never-return-this'), false);
});

test('session survives a process restart and remains bound to its user', async t => {
  const fixture = await startFixture(t);
  const session = await login(fixture.base, 'testarr');
  await fixture.restart();

  const bootstrap = await (await fetch(`${fixture.base}/api/bootstrap`, {headers:{cookie:session.cookie}})).json();
  assert.equal(bootstrap.authenticated, true);
  assert.equal(bootstrap.user.username, 'testarr');
  assert.equal(bootstrap.ownerAuthenticated, false);

  const sessionFile = fs.readFileSync(path.join(fixture.root, 'sessions.json'), 'utf8');
  assert.equal(sessionFile.includes(session.cookie.split('=')[1]), false);
});

test('appearance is validated, isolated per user, and survives account updates and restart', async t => {
  const fixture=await startFixture(t),user=await login(fixture.base,'testarr'),owner=await login(fixture.base,'owner');
  const save=(session,appearance)=>fetch(`${fixture.base}/api/account/appearance`,{method:'PUT',headers:{'content-type':'application/json',cookie:session.cookie,'x-csrf-token':session.csrf},body:JSON.stringify(appearance)});
  const userAppearance={theme:'solarized',density:'compact',sidebar:'compact',poster:'small'},ownerAppearance={theme:'graphite',density:'comfortable',sidebar:'expanded',poster:'large'};
  assert.equal((await save(user,userAppearance)).status,200);assert.equal((await save(owner,ownerAppearance)).status,200);
  assert.equal((await save(user,{...userAppearance,theme:'unknown'})).status,400);assert.equal((await save(user,{...userAppearance,extra:true})).status,400);
  const account=await fetch(`${fixture.base}/api/account`,{method:'PUT',headers:{'content-type':'application/json',cookie:user.cookie,'x-csrf-token':user.csrf},body:JSON.stringify({preferences:{notifications:false}})});assert.equal(account.status,200);assert.deepEqual((await account.json()).user.preferences.appearance,userAppearance);
  await fixture.restart();
  const userBootstrap=await (await fetch(`${fixture.base}/api/bootstrap`,{headers:{cookie:user.cookie}})).json(),ownerBootstrap=await (await fetch(`${fixture.base}/api/bootstrap`,{headers:{cookie:owner.cookie}})).json();
  assert.deepEqual(userBootstrap.user.preferences.appearance,userAppearance);assert.deepEqual(ownerBootstrap.user.preferences.appearance,ownerAppearance);assert.notDeepEqual(userBootstrap.user.preferences.appearance,ownerBootstrap.user.preferences.appearance);
});

test('rate limiting is isolated between authenticated sessions', async t => {
  const fixture = await startFixture(t);
  const first = await login(fixture.base, 'owner');
  const second = await login(fixture.base, 'testarr');
  const headers = {'content-type':'application/json', cookie:first.cookie, 'x-csrf-token':first.csrf};
  const responses = await Promise.all(Array.from({length:125}, () => fetch(`${fixture.base}/api/requests`, {
    method:'POST', headers, body:JSON.stringify({mediaRef:'expired-fixture-ref'})
  })));
  assert.equal(responses.some(response => response.status === 429), true);

  const otherSession = await fetch(`${fixture.base}/api/bootstrap`, {headers:{cookie:second.cookie}});
  assert.equal(otherSession.status, 200);
  assert.equal((await otherSession.json()).user.username, 'testarr');
});

test('owner maps an Emby profile and discovery uses that user watch history', async t => {
  const embyPort = await unusedPort();
  const radarrPort = await unusedPort();
  const seen = [];
  const embyHttp = require('node:http').createServer((request, response) => {
    seen.push(request.url);
    response.setHeader('content-type', 'application/json');
    if (request.url === '/Users') return response.end(JSON.stringify([{Id:'user-a',Name:'Shared'},{Id:'user-b',Name:'Test User'}]));
    if (request.url.startsWith('/Users/user-b/Items?')) return response.end(JSON.stringify({Items:[{Id:'played-seed',Type:'Movie',Name:'Played Seed',ProviderIds:{Tmdb:'10'}}]}));
    if (request.url.startsWith('/Items/played-seed/Similar?')) return response.end(JSON.stringify({Items:[{Id:'suggested',Type:'Movie',Name:'Personal Suggestion',ProductionYear:2025,ProviderIds:{Tmdb:'99'}}]}));
    if (request.url.startsWith('/Items?')) return response.end(JSON.stringify({Items:[{Id:'owned',Type:'Movie',Name:'Owned Movie',ProviderIds:{Tmdb:'1'}}],TotalRecordCount:1}));
    response.statusCode = 404;
    response.end('{}');
  });
  const radarrHttp = require('node:http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end('[]');
  });
  await new Promise(resolve => embyHttp.listen(embyPort, '127.0.0.1', resolve));
  await new Promise(resolve => radarrHttp.listen(radarrPort, '127.0.0.1', resolve));
  t.after(() => { embyHttp.close(); radarrHttp.close(); });

  const fixture = await startFixture(t, {
    PROVISIONARR_EMBY_URL:`http://127.0.0.1:${embyPort}`,
    PROVISIONARR_EMBY_API_KEY:'fixture-key',
    RADARR_URL:`http://127.0.0.1:${radarrPort}`
  });
  const owner = await login(fixture.base, 'owner');
  const mapping = await fetch(`${fixture.base}/api/admin/users/user`, {
    method:'PATCH',
    headers:{'content-type':'application/json', cookie:owner.cookie, 'x-csrf-token':owner.csrf},
    body:JSON.stringify({embyUserId:'user-b'})
  });
  assert.equal(mapping.status, 200);
  assert.equal((await mapping.json()).user.preferences.embyUserId, 'user-b');

  const user = await login(fixture.base, 'testarr');
  const discovery = await fetch(`${fixture.base}/api/discover`, {headers:{cookie:user.cookie}});
  assert.equal(discovery.status, 200);
  const payload = await discovery.json();
  assert.equal(payload.personalized, true);
  assert.equal(payload.inspired.some(item => item.title === 'Personal Suggestion'), true);
  assert.equal(seen.some(value => value.startsWith('/Users/user-b/Items?')), true);
});

test('ordinary account updates cannot change the owner-managed Emby profile mapping', async t => {
  const fixture = await startFixture(t);
  const usersFile = path.join(fixture.root, 'users.json');
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  users.find(user => user.id === 'user').preferences = {notifications:true, embyUserId:'owner-selected'};
  fs.writeFileSync(usersFile, JSON.stringify(users));

  const session = await login(fixture.base, 'testarr');
  const response = await fetch(`${fixture.base}/api/account`, {
    method:'PUT',
    headers:{'content-type':'application/json', cookie:session.cookie, 'x-csrf-token':session.csrf},
    body:JSON.stringify({displayName:'Test User', preferences:{notifications:false, embyUserId:'attacker-selected'}})
  });
  assert.equal(response.status, 200);
  const updated = (await response.json()).user;
  assert.equal(updated.preferences.notifications, false);
  assert.equal(updated.preferences.embyUserId, 'owner-selected');
});

test('owner approval cannot turn unknown season scope into an unbounded search', async t => {
  const sonarrPort = await unusedPort();
  let mutationCount = 0;
  const sonarrHttp = require('node:http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url.startsWith('/api/v3/series/lookup?')) return response.end(JSON.stringify([{
      title:'South Park',
      year:1997,
      tvdbId:75897,
      seasons:[{seasonNumber:1, monitored:false}]
    }]));
    if (request.url === '/api/v3/series' && request.method === 'GET') return response.end('[]');
    if (request.url === '/api/v3/rootfolder') return response.end('[{"path":"/tv"}]');
    if (request.url === '/api/v3/qualityprofile') return response.end('[{"id":1,"name":"Any"}]');
    if (request.url === '/api/v3/series' && request.method === 'POST') {
      mutationCount += 1;
      response.statusCode = 201;
      return response.end('{"id":42}');
    }
    if (request.url === '/api/v3/command' && request.method === 'POST') {
      mutationCount += 1;
      response.statusCode = 201;
      return response.end('{"id":7}');
    }
    response.end('[]');
  });
  await new Promise(resolve => sonarrHttp.listen(sonarrPort, '127.0.0.1', resolve));
  t.after(() => sonarrHttp.close());

  const fixture = await startFixture(t, {
    SONARR_URL:`http://127.0.0.1:${sonarrPort}`
  }, {
    pauseRequestsWhenStorageLow:false,
    userAutoApprove:false
  });
  const user = await login(fixture.base, 'testarr');
  const search = await (await fetch(`${fixture.base}/api/search?q=Southpark%20season%201`, {headers:{cookie:user.cookie}})).json();
  assert.equal(search.results[0].title, 'South Park');

  const proposalResponse = await fetch(`${fixture.base}/api/proposals`, {
    method:'POST',
    headers:{'content-type':'application/json', cookie:user.cookie, 'x-csrf-token':user.csrf},
    body:JSON.stringify({mediaRef:search.results[0].mediaRef})
  });
  assert.equal(proposalResponse.status, 201);
  const proposal = (await proposalResponse.json()).proposal;
  const confirmation = await fetch(`${fixture.base}/api/proposals/${proposal.id}/confirm`, {
    method:'POST',
    headers:{'content-type':'application/json', cookie:user.cookie, 'x-csrf-token':user.csrf},
    body:'{}'
  });
  assert.equal(confirmation.status, 201);
  const result = await confirmation.json();
  assert.equal(result.accepted, false);
  assert.equal(result.pendingApproval, true);
  assert.equal(mutationCount, 0);

  const requests = await (await fetch(`${fixture.base}/api/requests`, {headers:{cookie:user.cookie}})).json();
  assert.equal(requests.requests.length, 1);
  assert.equal(requests.requests[0].status, 'pending_approval');

  const owner = await login(fixture.base, 'owner');
  const approved = await fetch(`${fixture.base}/api/admin/requests/${result.requestId}/approve`, {
    method:'POST',
    headers:{'content-type':'application/json', cookie:owner.cookie, 'x-csrf-token':owner.csrf},
    body:'{}'
  });
  assert.equal(approved.status, 200);
  const approvalResult = await approved.json();
  assert.equal(approvalResult.accepted, false);
  assert.equal(approvalResult.pendingApproval, true);
  assert.equal(approvalResult.holdReason, 'quota_scope_unknown');
  assert.equal(mutationCount, 0);
});

test('stale accepted requests are reconciled against the ARR library before duplicate suppression', async t => {
  const radarrPort = await unusedPort();
  let mutationCount = 0;
  const radarrHttp = require('node:http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    const target = new URL(request.url, 'http://fixture');
    if (target.pathname === '/api/v3/movie/lookup') return response.end('[{"title":"Stale Movie","year":2025,"tmdbId":123}]');
    if (target.pathname === '/api/v3/movie' && request.method === 'GET') return response.end('[]');
    if (target.pathname === '/api/v3/queue') return response.end(JSON.stringify({records:[]}));
    if (target.pathname === '/api/v3/rootfolder') return response.end('[{"path":"/movies"}]');
    if (target.pathname === '/api/v3/qualityprofile') return response.end('[{"id":1,"name":"Any"}]');
    if (target.pathname === '/api/v3/movie' && request.method === 'POST') {
      mutationCount += 1;
      response.statusCode = 201;
      return response.end('{"id":321}');
    }
    response.end('[]');
  });
  await new Promise(resolve => radarrHttp.listen(radarrPort, '127.0.0.1', resolve));
  t.after(() => radarrHttp.close());

  const fixture = await startFixture(t, {RADARR_URL:`http://127.0.0.1:${radarrPort}`}, {pauseRequestsWhenStorageLow:false,userActiveRequestLimit:1});
  const user = await login(fixture.base, 'testarr');
  fs.writeFileSync(path.join(fixture.root, 'requests.json'), JSON.stringify([{
    id:'stale-request', title:'Stale Movie', service:'Movies', createdAt:new Date(Date.now()-10*60*1000).toISOString(), status:'accepted', arrId:999, requestedBy:'user'
  }]));

  const search = await (await fetch(`${fixture.base}/api/search?q=Stale%20Movie`, {headers:{cookie:user.cookie}})).json();
  const response = await fetch(`${fixture.base}/api/requests`, {
    method:'POST',
    headers:{'content-type':'application/json', cookie:user.cookie, 'x-csrf-token':user.csrf},
    body:JSON.stringify({mediaRef:search.results[0].mediaRef})
  });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.equal(result.accepted, true);
  assert.equal(result.alreadyRequested, undefined);
  assert.equal(mutationCount, 1);
  const requests = JSON.parse(fs.readFileSync(path.join(fixture.root, 'requests.json'), 'utf8'));
  assert.equal(requests.find(item => item.id === 'stale-request').status, 'stale');
});

test('storage-held requests clearly state that no ARR request was sent', async t => {
  const radarrPort = await unusedPort();
  let mutationCount = 0;
  const radarrHttp = require('node:http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    const target = new URL(request.url, 'http://fixture');
    if (target.pathname === '/api/v3/movie/lookup') return response.end('[{"title":"Storage Test Movie","year":2025,"tmdbId":456}]');
    if (target.pathname === '/api/v3/movie' && request.method === 'GET') return response.end('[]');
    if (target.pathname === '/api/v3/queue') return response.end('{"records":[]}');
    if (target.pathname === '/api/v3/movie' && request.method === 'POST') {
      mutationCount += 1;
      response.statusCode = 201;
      return response.end('{"id":654}');
    }
    response.end('[]');
  });
  await new Promise(resolve => radarrHttp.listen(radarrPort, '127.0.0.1', resolve));
  t.after(() => radarrHttp.close());

  const fixture = await startFixture(t, {
    RADARR_URL:`http://127.0.0.1:${radarrPort}`,
    PROVISIONARR_MEDIA_ROOT:'/tmp'
  }, {pauseRequestsWhenStorageLow:true, minFreeGb:999999, minFreePercent:1});
  const user = await login(fixture.base, 'testarr');
  const search = await (await fetch(`${fixture.base}/api/search?q=Storage%20Test%20Movie`, {headers:{cookie:user.cookie}})).json();
  const response = await fetch(`${fixture.base}/api/requests`, {
    method:'POST',
    headers:{'content-type':'application/json', cookie:user.cookie, 'x-csrf-token':user.csrf},
    body:JSON.stringify({mediaRef:search.results[0].mediaRef})
  });
  const result = await response.json();
  assert.equal(response.status, 202);
  assert.equal(result.accepted, false);
  assert.equal(result.pendingApproval, true);
  assert.match(result.message, /no request was sent to Sonarr or Radarr/);
  assert.equal(mutationCount, 0);
  const requests = await (await fetch(`${fixture.base}/api/requests`, {headers:{cookie:user.cookie}})).json();
  assert.equal(requests.requests[0].holdReason, 'storage_low');
});

test('concurrent requests cannot exceed an ordinary user active-request allotment', async t => {
  const radarrPort = await unusedPort();
  let mutationCount = 0;
  const radarrHttp = require('node:http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    const target = new URL(request.url, 'http://fixture');
    if (target.pathname === '/api/v3/movie/lookup') {
      const term = target.searchParams.get('term') || 'Movie';
      const id = term.includes('Second') ? 202 : 101;
      return response.end(JSON.stringify([{title:term,year:2026,tmdbId:id}]));
    }
    if (target.pathname === '/api/v3/movie' && request.method === 'GET') return response.end('[]');
    if (target.pathname === '/api/v3/queue') return response.end('{"records":[]}');
    if (target.pathname === '/api/v3/rootfolder') return response.end('[{"path":"/movies"}]');
    if (target.pathname === '/api/v3/qualityprofile') return response.end('[{"id":1,"name":"Any"}]');
    if (target.pathname === '/api/v3/movie' && request.method === 'POST') {
      mutationCount += 1;
      return setTimeout(() => { response.statusCode = 201; response.end(`{"id":${mutationCount}}`); }, 100);
    }
    response.end('[]');
  });
  await new Promise(resolve => radarrHttp.listen(radarrPort, '127.0.0.1', resolve));
  t.after(() => radarrHttp.close());

  const fixture = await startFixture(t, {RADARR_URL:`http://127.0.0.1:${radarrPort}`}, {
    pauseRequestsWhenStorageLow:false,
    userAutoApprove:true,
    userActiveRequestLimit:1
  });
  const user = await login(fixture.base, 'testarr');
  const headers = {cookie:user.cookie};
  const first = await (await fetch(`${fixture.base}/api/search?q=First%20Movie`, {headers})).json();
  const second = await (await fetch(`${fixture.base}/api/search?q=Second%20Movie`, {headers})).json();
  assert.equal(first.results.length, 1);
  assert.equal(second.results.length, 1);

  const submitHeaders = {'content-type':'application/json', cookie:user.cookie, 'x-csrf-token':user.csrf};
  const responses = await Promise.all([
    fetch(`${fixture.base}/api/requests`, {method:'POST',headers:submitHeaders,body:JSON.stringify({mediaRef:first.results[0].mediaRef})}),
    fetch(`${fixture.base}/api/requests`, {method:'POST',headers:submitHeaders,body:JSON.stringify({mediaRef:second.results[0].mediaRef})})
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 202]);
  assert.equal(mutationCount, 1);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(results.filter(result => result.accepted).length, 1);
  assert.equal(results.filter(result => result.pendingApproval).length, 1);
});

test('quota settings preserve zero, per-user inheritance, and owner exemption', async t => {
  const fixture=await startFixture(t,{}, {pauseRequestsWhenStorageLow:false,userActiveRequestLimit:5});
  const owner=await login(fixture.base,'owner');
  const update=await fetch(`${fixture.base}/api/admin/settings`,{method:'PUT',headers:{'content-type':'application/json',cookie:owner.cookie,'x-csrf-token':owner.csrf},body:JSON.stringify({userRequestLimitHourly:0,userRequestLimit12Hours:7,userRequestLimit24Hours:null})});
  assert.equal(update.status,200);const settings=(await update.json()).settings;assert.equal(settings.userRequestLimitHourly,0);assert.equal(settings.userRequestLimit12Hours,7);assert.equal(settings.userRequestLimit24Hours,null);assert.equal(settings.userActiveRequestLimit,5);
  const patch=await fetch(`${fixture.base}/api/admin/users/user/quota`,{method:'PATCH',headers:{'content-type':'application/json',cookie:owner.cookie,'x-csrf-token':owner.csrf},body:JSON.stringify({hourly:3,twelveHours:'inherit',twentyFourHours:null,active:4})});
  assert.equal(patch.status,200);const changed=await patch.json();assert.deepEqual(changed.user.quota,{hourly:3,twentyFourHours:null,active:4});assert.equal(changed.quota.policy.windows.hourly.limit,3);assert.equal(changed.quota.policy.windows.twelveHours.limit,7);assert.equal(changed.quota.policy.windows.twentyFourHours.limit,null);assert.equal(changed.quota.policy.active.limit,4);
  const users=await (await fetch(`${fixture.base}/api/admin/users`,{headers:{cookie:owner.cookie}})).json(),ownerRow=users.users.find(user=>user.id==='owner');assert.equal(ownerRow.quotaEffective.policy.ownerExempt,true);assert.equal(ownerRow.quotaEffective.policy.active.limit,null);
});

test('allowance requests deduplicate, notify once, and dispatch one linked movie after owner approval', async t => {
  const radarrPort=await unusedPort();let mutations=0;
  const radarr=require('node:http').createServer((request,response)=>{response.setHeader('content-type','application/json');const target=new URL(request.url,'http://fixture');if(target.pathname==='/api/v3/movie/lookup')return response.end('[{"title":"Allowance Movie","year":2026,"tmdbId":717}]');if(target.pathname==='/api/v3/movie'&&request.method==='GET')return response.end('[]');if(target.pathname==='/api/v3/queue')return response.end('{"records":[]}');if(target.pathname==='/api/v3/rootfolder')return response.end('[{"path":"/movies"}]');if(target.pathname==='/api/v3/qualityprofile')return response.end('[{"id":1,"name":"Any"}]');if(target.pathname==='/api/v3/movie'&&request.method==='POST'){mutations++;response.statusCode=201;return response.end('{"id":717}');}response.end('[]');});
  await new Promise(resolve=>radarr.listen(radarrPort,'127.0.0.1',resolve));t.after(()=>radarr.close());
  const fixture=await startFixture(t,{RADARR_URL:`http://127.0.0.1:${radarrPort}`},{pauseRequestsWhenStorageLow:false,userActiveRequestLimit:5,userRequestLimitHourly:0,userRequestLimit12Hours:null,userRequestLimit24Hours:0,notificationsEnabled:true});
  const users=JSON.parse(fs.readFileSync(path.join(fixture.root,'users.json'),'utf8'));users.find(user=>user.id==='owner').email='owner@example.com';users.find(user=>user.id==='user').email='user@example.com';fs.writeFileSync(path.join(fixture.root,'users.json'),JSON.stringify(users));
  const user=await login(fixture.base,'testarr'),search=await (await fetch(`${fixture.base}/api/search?q=Allowance%20Movie`,{headers:{cookie:user.cookie}})).json();
  const heldResponse=await fetch(`${fixture.base}/api/requests`,{method:'POST',headers:{'content-type':'application/json',cookie:user.cookie,'x-csrf-token':user.csrf},body:JSON.stringify({mediaRef:search.results[0].mediaRef,idempotencyKey:'allowance-movie'})});assert.equal(heldResponse.status,202);const held=await heldResponse.json();assert.equal(held.holdReason,'quota_reached');assert.deepEqual(held.quota.blockedWindows,['hourly','twentyFourHours']);assert.equal(mutations,0);
  const submit=()=>fetch(`${fixture.base}/api/allowance-requests`,{method:'POST',headers:{'content-type':'application/json',cookie:user.cookie,'x-csrf-token':user.csrf},body:JSON.stringify({requestedItems:1,reason:'Family movie night',requestId:held.requestId})});
  const first=await submit();assert.equal(first.status,201);const allowance=(await first.json()).allowanceRequest;const repeated=await submit();assert.equal(repeated.status,200);assert.equal((await repeated.json()).deduplicated,true);
  const notificationState=JSON.parse(fs.readFileSync(path.join(fixture.root,'notification-state.json'),'utf8'));assert.equal(notificationState.notifications.filter(item=>item.type==='allowance').length,1);assert.equal(notificationState.emailQueue.filter(item=>item.eventKey?.includes(allowance.id)).length,1);
  const owner=await login(fixture.base,'owner'),queue=await (await fetch(`${fixture.base}/api/admin/allowance-requests?state=pending`,{headers:{cookie:owner.cookie}})).json();assert.equal(queue.requests.length,1);assert.equal(queue.requests[0].requester.id,'user');
  const decisionBody={decision:'approve',approvedItems:1,windows:['hourly','twentyFourHours'],expiresAt:new Date(Date.now()+60*60*1000).toISOString(),revision:allowance.revision};
  const decide=()=>fetch(`${fixture.base}/api/admin/allowance-requests/${allowance.id}/decision`,{method:'POST',headers:{'content-type':'application/json',cookie:owner.cookie,'x-csrf-token':owner.csrf},body:JSON.stringify(decisionBody)});
  const decided=await decide();assert.equal(decided.status,200);const result=await decided.json();assert.equal(result.allowanceRequest.state,'approved');assert.equal(result.dispatch.started,true);assert.equal(mutations,1);
  const replay=await decide();assert.equal(replay.status,200);assert.equal((await replay.json()).dispatch.attempted,false);assert.equal(mutations,1);
  const quota=await (await fetch(`${fixture.base}/api/quota`,{headers:{cookie:user.cookie}})).json();assert.equal(quota.usage.windows.hourly.used,0);assert.equal(quota.usage.windows.hourly.grantCovered,1);
});

async function recoveryFixture(t, respond) {
  const writes = [];
  const upstream = require('node:http').createServer((req, res) => {
    const route = new URL(req.url, 'http://fixture').pathname;
    if (req.method !== 'GET') writes.push([req.method, route]);
    const send = (value, status = 200) => {
      res.writeHead(status, {'content-type':'application/json'});
      res.end(JSON.stringify(value));
    };
    if (route === '/api/v3/rootfolder') return send([{path:'/fixture'}]);
    if (route === '/api/v3/qualityprofile') return send([{id:1, name:'Any'}]);
    if (route === '/api/v3/queue') return send({records:[]});
    respond(route, req.method, send);
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => upstream.close());
  const url = 'http://127.0.0.1:' + upstream.address().port;
  const f = await startFixture(t, {SONARR_URL:url, RADARR_URL:url}, {pauseRequestsWhenStorageLow:false});
  const owner = await login(f.base, 'owner');
  const headers = {cookie:owner.cookie, 'x-csrf-token':owner.csrf, 'content-type':'application/json'};
  const get = async route => (await fetch(f.base + route, {headers})).json();
  const post = (route, body = {}) => fetch(f.base + route, {method:'POST', headers, body:JSON.stringify(body)});
  const read = name => JSON.parse(fs.readFileSync(path.join(f.root, name)));
  return {...f, writes, get, post, ledger:() => read('request-quotas.json'), history:() => read('requests.json')};
}

test('startup recovers only provable admissions, refunds once, and never resends work', async t => {
  const f = await recoveryFixture(t, (route, method, send) => send({}, 503));
  const at = new Date().toISOString();
  const admissions = ['reserved', 'dispatching', 'uncertain', 'dispatching'].map((state, index) => ({
    id:'id-' + index, operationId:'op-' + index, userId:'user', requestId:'r-' + index,
    cost:1, identities:['movie:' + (index + 1)], state, reservedAt:at,
    metadata:{service:'radarr', tmdbId:index + 1}
  }));
  Object.assign(admissions[0], {grantId:'g', grantUnits:1});
  const grant = {id:'g', userId:'user', totalItems:1, remainingItems:0, consumedItems:1, windows:['hourly'], revision:1};
  fs.writeFileSync(path.join(f.root, 'request-quotas.json'), JSON.stringify({
    version:1, trackingStartedAt:at, admissions, grants:[grant], allowanceRequests:[]
  }));
  const saved = {id:'r-3', title:'Saved', createdAt:at, status:'accepted', requestedBy:'user', service:'Movies', tmdbId:4, arrId:140};
  fs.writeFileSync(path.join(f.root, 'requests.json'), JSON.stringify([saved, {...saved, id:'r-1', tmdbId:77}]));
  for (const signal of ['SIGKILL', 'SIGTERM']) {
    await f.restart(signal);
    assert.deepEqual(f.ledger().admissions.map(row => row.state), ['released', 'uncertain', 'uncertain', 'accepted']);
    assert.equal(f.ledger().admissions[3].arrId, 140);
    assert.equal(f.ledger().grants[0].remainingItems, 1);
    assert.equal(f.ledger().grants[0].revision, 2);
    assert.equal(f.history().length, 2);
    assert.equal((await f.get('/api/admin/quota/admissions')).admissions.length, 2);
    assert.deepEqual(f.writes, []);
  }
});

test('legacy crash between history and ledger writes reuses the unique matching history row', async t => {
  const f = await recoveryFixture(t, (route, method, send) => send([{tmdbId:707,id:500}]));
  const at = new Date().toISOString();
  const saved = {id:'legacy', title:'Legacy', createdAt:at, status:'accepted', requestedBy:'user',
    service:'Movies', tmdbId:707, arrId:500};
  const admission = {id:'prior', state:'dispatching', userId:'user', operationId:'preupgrade',
    requestId:null, identities:['movie:707'], cost:1, reservedAt:at,
    metadata:{service:'radarr', tmdbId:707, title:'Legacy'}};
  fs.writeFileSync(path.join(f.root, 'requests.json'), JSON.stringify([saved]));
  fs.writeFileSync(path.join(f.root, 'request-quotas.json'), JSON.stringify({
    version:1, trackingStartedAt:at, admissions:[admission], grants:[], allowanceRequests:[]
  }));
  await f.restart();
  const recovery = await f.post('/api/admin/quota/admissions/prior/reconcile');
  assert.equal((await recovery.json()).state, 'accepted');
  assert.equal(f.ledger().admissions[0].requestId, saved.id);
  assert.deepEqual(f.history(), [saved]);
  assert.deepEqual(f.writes, []);
});

test('interrupted approval can be retried and replaces its pending row exactly once', async t => {
  const f = await recoveryFixture(t, (route, method, send) => {
    if (route === '/api/v3/movie' && method === 'POST') return send({id:200}, 201);
    send([]);
  });
  const at = new Date().toISOString();
  const item = {title:'Retry Movie', kind:'movie', tmdbId:808, serviceId:'radarr'};
  const pending = {id:'held', createdAt:at, title:item.title, service:'Movies', requestedBy:'user',
    requestItem:item, status:'pending_approval'};
  const admission = {id:'prior', state:'reserved', userId:'user', operationId:'owner-approval:held',
    requestId:'held', identities:['movie:808'], cost:1, reservedAt:at,
    metadata:{service:'radarr', tmdbId:808, ownerOverride:true}};
  fs.writeFileSync(path.join(f.root, 'requests.json'), JSON.stringify([pending]));
  fs.writeFileSync(path.join(f.root, 'request-quotas.json'), JSON.stringify({
    version:1, trackingStartedAt:at, admissions:[admission], grants:[], allowanceRequests:[]
  }));
  await f.restart('SIGKILL');
  const approval = await f.post('/api/admin/requests/held/approve');
  assert.equal((await approval.json()).accepted, true);
  assert.deepEqual(f.history().map(row => [row.id,row.status]), [['held','accepted']]);
  assert.deepEqual(f.ledger().admissions.map(row => row.state), ['released','accepted']);
  assert.equal((await f.post('/api/admin/requests/held/approve')).status, 404);
  assert.deepEqual(f.writes, [['POST','/api/v3/movie']]);
});

test('a killed movie submission reconciles to its reserved request ID without a second POST', async t => {
  const movie = {tmdbId:909, title:'Interrupted Movie', year:2025};
  const started = Promise.withResolvers();
  let created = false;
  const f = await recoveryFixture(t, (route, method, send) => {
    if (route === '/api/v3/movie/lookup') return send([movie]);
    if (route === '/api/v3/movie') {
      if (method === 'POST') {
        created = true;
        started.resolve();
        return;
      }
      return send(created ? [{...movie, id:150}] : []);
    }
    send([]);
  });
  const search = await f.get('/api/search?q=Interrupted%20Movie');
  const pending = f.post('/api/requests', {mediaRef:search.results[0].mediaRef, idempotencyKey:'interrupted'}).catch(() => null);
  await Promise.race([started.promise, pending.then(() => assert.fail('submission never reached Radarr'))]);
  const [before] = f.ledger().admissions;
  assert.equal(before.state, 'dispatching');
  await f.restart('SIGKILL');
  assert.equal(await pending, null);
  assert.ok(before.requestId);
  assert.equal(f.ledger().admissions[0].state, 'uncertain');
  for (let i = 0; i < 2; i++) {
    const recovery = await f.post('/api/admin/quota/admissions/' + before.id + '/reconcile');
    assert.equal((await recovery.json()).state, 'accepted');
    assert.deepEqual(f.history().map(row => row.id), [before.requestId]);
    assert.equal(f.history()[0].arrId, 150);
    await f.restart();
  }
  assert.deepEqual(f.writes, [['POST','/api/v3/movie']]);
});

for (const fault of ['unavailable', 'count changed']) {
  test('new Sonarr series remains visible for review after episode lookup ' + fault, async t => {
    const show = {title:'Finite Show', tvdbId:808, seasons:[{seasonNumber:1, statistics:{totalEpisodeCount:2}}]};
    let created = false;
    const f = await recoveryFixture(t, (route, method, send) => {
      if (route === '/api/v3/series/lookup') return send([show]);
      if (route === '/api/v3/series') {
        if (method === 'POST') {
          created = true;
          return send({...show, id:20}, 201);
        }
        return send(created ? [{...show, id:20}] : []);
      }
      if (route === '/api/v3/episode') return fault === 'unavailable'
        ? send({}, 503) : send([{id:10, seasonNumber:1, monitored:false}]);
      send([]);
    });
    const search = await f.get('/api/search?q=Finite%20Show%20season%201');
    const submission = {mediaRef:search.results[0].mediaRef, idempotencyKey:'new-show'};
    const response = await f.post('/api/requests', submission);
    assert.ok(response.status >= 400, await response.text());
    assert.equal(created, true);
    await f.restart();
    const [admission] = (await f.get('/api/admin/quota/admissions')).admissions;
    assert.equal(admission?.state, 'uncertain');
    assert.equal(admission.metadata.arrId, 20);
    assert.equal(f.history()[0].arrId, 20);
    assert.equal(f.history()[0].reconciliationRequired, true);
    const retry = await f.get('/api/search?q=Finite%20Show%20season%201');
    const replay = await f.post('/api/requests', {mediaRef:retry.results[0].mediaRef, idempotencyKey:'new-attempt'});
    assert.equal((await replay.json()).reconciliationRequired, true);
    const reconcile = () => f.post('/api/admin/quota/admissions/' + admission.id + '/reconcile');
    const expected = fault === 'unavailable' ? 'uncertain' : 'released';
    assert.equal((await (await reconcile()).json()).state, expected);
    assert.equal((await (await reconcile()).json()).state, expected);
    assert.equal(f.history()[0].reconciliationRequired, expected !== 'released');
    assert.deepEqual(f.writes, [['POST','/api/v3/series']]);
  });
}

test('ordinary season requests monitor and search missing monitored and unmonitored episodes without active downloads', async t => {
  const sonarrPort=await unusedPort(),calls=[];let libraryReads=0;
  const sonarr=require('node:http').createServer(async(request,response)=>{response.setHeader('content-type','application/json');const target=new URL(request.url,'http://fixture'),body=await new Promise(resolve=>{let value='';request.on('data',chunk=>value+=chunk);request.on('end',()=>resolve(value?JSON.parse(value):null));});calls.push({method:request.method,path:target.pathname,body});if(target.pathname==='/api/v3/series/lookup')return response.end('[{"id":20,"title":"Finite Show","year":2026,"tvdbId":808,"seasons":[{"seasonNumber":1,"statistics":{"totalEpisodeCount":4}}]}]');if(target.pathname==='/api/v3/series'&&request.method==='GET'){libraryReads++;return response.end(libraryReads===1?'[]':'[{"id":20,"title":"Finite Show","tvdbId":808,"seasons":[{"seasonNumber":1,"monitored":false}]}]');}if(target.pathname==='/api/v3/queue')return response.end('{"records":[]}');if(target.pathname==='/api/v3/episode'&&request.method==='GET')return response.end('[{"id":1,"seasonNumber":1,"episodeNumber":1,"hasFile":true,"monitored":true},{"id":2,"seasonNumber":1,"episodeNumber":2,"hasFile":false,"monitored":true},{"id":3,"seasonNumber":1,"episodeNumber":3,"hasFile":false,"monitored":false},{"id":4,"seasonNumber":1,"episodeNumber":4,"hasFile":false,"monitored":false}]');if(target.pathname==='/api/v3/episode/monitor'&&request.method==='PUT')return response.end('{}');if(target.pathname==='/api/v3/command'&&request.method==='POST'){response.statusCode=201;return response.end('{"id":9}');}response.end('[]');});
  await new Promise(resolve=>sonarr.listen(sonarrPort,'127.0.0.1',resolve));t.after(()=>sonarr.close());
  const fixture=await startFixture(t,{SONARR_URL:`http://127.0.0.1:${sonarrPort}`},{pauseRequestsWhenStorageLow:false,userActiveRequestLimit:5,userRequestLimitHourly:10,userRequestLimit12Hours:10,userRequestLimit24Hours:10}),user=await login(fixture.base,'testarr');
  const search=await (await fetch(`${fixture.base}/api/search?q=Finite%20Show%20season%201`,{headers:{cookie:user.cookie}})).json();assert.ok(search.results?.[0],JSON.stringify(search));const response=await fetch(`${fixture.base}/api/requests`,{method:'POST',headers:{'content-type':'application/json',cookie:user.cookie,'x-csrf-token':user.csrf},body:JSON.stringify({mediaRef:search.results[0].mediaRef,idempotencyKey:'finite-season'})});assert.equal(response.status,201);const result=await response.json();assert.equal(result.quotaCost,3);assert.deepEqual(result.episodeIds,[2,3,4]);
  assert.deepEqual(calls.find(call=>call.path==='/api/v3/episode/monitor')?.body,{episodeIds:[2,3,4],monitored:true});assert.deepEqual(calls.find(call=>call.path==='/api/v3/command'&&call.method==='POST')?.body,{name:'EpisodeSearch',episodeIds:[2,3,4]});assert.equal(calls.some(call=>call.path==='/api/v3/series/20'&&call.method==='PUT'),false);
  const owner=await login(fixture.base,'owner');
  const repeat=await fetch(`${fixture.base}/api/requests`,{method:'POST',headers:{'content-type':'application/json',cookie:owner.cookie,'x-csrf-token':owner.csrf},body:JSON.stringify({mediaRef:search.results[0].mediaRef})});
  const repeated=await repeat.json();assert.equal(repeated.accepted,false);assert.equal(repeated.requestId,undefined);assert.equal(calls.filter(call=>call.path==='/api/v3/command'&&call.method==='POST').length,1);
});

test('All seasons previews missing regular episodes and rechecks the confirmed scope', async t => {
  const http=require('node:http'),calls=[];
  const show={id:20,title:'All Seasons Show',tvdbId:808,seasons:[{seasonNumber:0},{seasonNumber:1},{seasonNumber:2}]};
  const episodes=[
    {id:1,seasonNumber:0,episodeNumber:1,hasFile:false,monitored:false},
    {id:2,seasonNumber:1,episodeNumber:1,hasFile:true,monitored:false},
    {id:3,seasonNumber:1,episodeNumber:2,hasFile:false,monitored:false},
    {id:4,seasonNumber:2,episodeNumber:1,hasFile:false,monitored:true},
    {id:5,seasonNumber:2,episodeNumber:2,hasFile:false,monitored:false},
    {id:6,seasonNumber:2,episodeNumber:3,hasFile:false,monitored:false,airDateUtc:'2099-01-01T00:00:00Z'}
  ];
  const upstream=http.createServer(async(req,res)=>{
    let text='';for await(const chunk of req)text+=chunk;
    const url=new URL(req.url,'http://fixture');res.setHeader('content-type','application/json');
    if(req.method!=='GET')calls.push({path:url.pathname,body:text?JSON.parse(text):null});
    const send=value=>res.end(JSON.stringify(value));
    if(url.pathname==='/api/v3/series')return send([show]);
    if(url.pathname==='/api/v3/series/20')return send(show);
    if(url.pathname==='/api/v3/episode')return send(episodes);
    if(url.pathname==='/api/v3/queue')return send({records:[{seriesId:20,episodeId:4,status:'downloading'}]});
    return send([]);
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));t.after(()=>upstream.close());
  const fixture=await startFixture(t,{SONARR_URL:`http://127.0.0.1:${upstream.address().port}`},{pauseRequestsWhenStorageLow:false,userActiveRequestLimit:5,userRequestLimitHourly:5});
  const user=await login(fixture.base,'testarr'),headers={'content-type':'application/json',cookie:user.cookie,'x-csrf-token':user.csrf};
  const detail=await (await fetch(`${fixture.base}/api/titles/series/tvdb/808`,{headers})).json();
  assert.equal(detail.allSeasons.requestable,true);assert.equal(detail.allSeasons.allSeasons,true);
  const mediaRef=detail.allSeasons.mediaRef;
  const post=(route,body)=>fetch(`${fixture.base}${route}`,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post('/api/requests',{mediaRef})).status,409);
  const preview=await (await post('/api/requests/preview',{mediaRef})).json();
  assert.equal(preview.cost,2);assert.equal(calls.length,0);
  episodes.push({id:7,seasonNumber:2,episodeNumber:4,hasFile:false,monitored:false});
  assert.equal((await post('/api/requests',{mediaRef,previewId:preview.previewId})).status,409);
  assert.equal(calls.length,0);
  const refreshed=await (await post('/api/requests/preview',{mediaRef})).json();assert.equal(refreshed.cost,3);
  const accepted=await post('/api/requests',{mediaRef,previewId:refreshed.previewId});assert.equal(accepted.status,201);
  const result=await accepted.json();assert.equal(result.quotaCost,3);assert.deepEqual(result.episodeIds,[3,5,7]);
  assert.deepEqual(calls,[{path:'/api/v3/episode/monitor',body:{episodeIds:[3,5,7],monitored:true}},{path:'/api/v3/command',body:{name:'EpisodeSearch',episodeIds:[3,5,7]}}]);
  const quota=await (await fetch(`${fixture.base}/api/quota`,{headers})).json();assert.equal(quota.usage.windows.hourly.used,3);
  for(const episode of episodes)if([3,5,7].includes(episode.id))episode.hasFile=true;
  const records=JSON.parse(fs.readFileSync(path.join(fixture.root,'requests.json'),'utf8'));
  records.push({id:'held-same-series',title:show.title,service:'TV',arrId:20,requestedBy:'user',requestedSeason:1,status:'pending_approval'});
  fs.writeFileSync(path.join(fixture.root,'requests.json'),JSON.stringify(records));
  const history=await (await fetch(`${fixture.base}/api/requests`,{headers})).json();
  assert.equal(history.requests.find(item=>item.id===result.requestId).displayStatus,'available');
  assert.equal(history.requests.find(item=>item.id==='held-same-series').displayStatus,'pending_approval');
  assert.equal(history.summary.quota.usage.active.used,0);
});
