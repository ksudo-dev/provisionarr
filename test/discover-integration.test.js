const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');

function media(id, kind = 'movie') {
  return {kind, serviceId: kind === 'series' ? 'sonarr' : 'radarr', service: kind === 'series' ? 'TV' : 'Movies', tmdbId: id, identity: `${kind}:tmdb:${id}`, title: `Example ${kind} ${id}`, year: 2026, releaseDate: '2026-11-01', overview: 'Fixture catalog item', poster: null, backdrop: 'https://image.tmdb.org/t/p/w1280/fixture.jpg', genres: [18], requestable: kind === 'movie'};
}

async function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-discover-integration-'));
  const stateFile = path.join(root, 'catalog.json'), callsFile = path.join(root, 'calls.jsonl');
  const state = {movie: {trending: [media(1)], popular: [media(2)], topRated: [media(3)], newReleases: [media(4)]}, series: {trending: [media(11, 'series')], popular: [media(12, 'series')], topRated: [media(13, 'series')], newReleases: [media(14, 'series')]}, resolve: {}, ...options.catalog};
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const upstreamCalls = [];
  const upstream = http.createServer((req, res) => {
    upstreamCalls.push(req.url);
    const url = new URL(req.url, 'http://fixture');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/Items') {
      if (options.embyDown) {res.statusCode = 503; return res.end('{}');}
      return res.end(JSON.stringify({Items: options.owned || [], TotalRecordCount: (options.owned || []).length}));
    }
    if (url.pathname.startsWith('/Users/')) {
      const profile = url.pathname.split('/')[2];
      const history = url.searchParams.get('Filters') === 'IsPlayed';
      return res.end(JSON.stringify({Items: history ? [{Id: `seed-${profile}`, Type: 'Movie', Name: `Private watched ${profile}`, ProviderIds: {Tmdb: profile === 'a' ? '91' : '92'}}] : [], TotalRecordCount: history ? 1 : 0}));
    }
    if (url.pathname.endsWith('/Similar')) {
      const profile = url.searchParams.get('UserId');
      return res.end(JSON.stringify({Items: [{Id: `personal-${profile}`, Type: 'Movie', Name: `Personal for ${profile}`, ProviderIds: {Tmdb: profile === 'a' ? '81' : '82'}}]}));
    }
    if (url.pathname === '/api/v3/movie') {res.statusCode=options.arrMovieStatus||200;return res.end(JSON.stringify(options.arrMovieMalformed?{}:options.arrMovies||[]));}
    if (url.pathname === '/api/v3/series') return res.end(JSON.stringify(options.arrSeries || []));
    res.end(JSON.stringify({records: []}));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
  const socket = http.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const salt = crypto.randomBytes(16).toString('hex'), password = 'fixture-password-123', hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const users = [{id: 'a', username: 'user-a', role: 'user', salt, hash, preferences: options.linked ? {embyUserId: 'a'} : {}}, {id: 'b', username: 'user-b', role: 'user', salt, hash, preferences: options.linked ? {embyUserId: 'b'} : {}}];
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify(users));
  const preload = path.join(root, 'tmdb-fixture.cjs');
  fs.writeFileSync(preload, `const fs=require('node:fs'),Module=require('node:module'),original=Module._load;
const state=()=>JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)},'utf8'));
const record=(method,options)=>fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({method,options})+'\\n');
const client={configured:()=>true,catalog:async options=>{record('catalog',options);return {source:'tmdb',status:'ready',fetchedAt:'2026-12-05T12:00:00.000Z',rails:state()[options.type],errors:{}};},resolve:async item=>{record('resolve',{id:item.tmdbId});const tvdbId=Object.prototype.hasOwnProperty.call(state().resolve,item.tmdbId)?state().resolve[item.tmdbId]:item.tmdbId+1000;return {...item,tvdbId,requestable:Boolean(tvdbId),requestUnavailableReason:tvdbId?'':'No compatible TV identifier.'};},regions:async()=>({items:[{code:'US',name:'United States'},{code:'CA',name:'Canada'}]}),providers:async options=>{record('providers',options);return {items:[{id:8,name:'Example Streaming'}]};},genres:async options=>{record('genres',options);return {items:[{id:18,name:'Drama'}]};}};
Module._load=function(name,...args){if(name==='./lib/tmdb-discovery')return {createTmdbDiscovery:()=>client};return original.call(this,name,...args);};
`);
  const child = spawn(process.execPath, ['--require', preload, path.join(__dirname, '..', 'server.js')], {stdio: 'ignore', env: {...process.env, PORT: String(port), PROVISIONARR_LISTEN_HOST: '127.0.0.1', PROVISIONARR_CONFIG_ROOT: root, PROVISIONARR_REQUEST_LOG: path.join(root, 'requests.json'), PROVISIONARR_USERS_FILE: path.join(root, 'users.json'), PROVISIONARR_SETTINGS_FILE: path.join(root, 'settings.json'), PROVISIONARR_ADMIN_FILE: path.join(root, 'admin.json'), PROVISIONARR_SESSION_FILE: path.join(root, 'sessions.json'), PROVISIONARR_AUDIT_FILE: path.join(root, 'audit.jsonl'), PROVISIONARR_TMDB_TOKEN_FILE: path.join(root, 'do-not-read-token'), PROVISIONARR_EMBY_URL: upstreamUrl, PROVISIONARR_EMBY_API_KEY: 'fixture-key', RADARR_URL: upstreamUrl, SONARR_URL: upstreamUrl}});
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await new Promise(resolve => child.exitCode === null ? child.once('exit', resolve) : resolve());
    await new Promise(resolve => upstream.close(resolve));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {if ((await fetch(`${base}/api/bootstrap`)).ok) {ready = true; break;}} catch {}
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(ready, true, 'fixture server started');
  async function login(username = 'user-a') {
    const response = await fetch(`${base}/api/auth/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({username, password})});
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const cookie = await login();
  return {base, cookie, login, upstreamCalls, calls: () => fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [], get: async (url, useCookie = cookie) => fetch(`${base}${url}`, {headers: {cookie: useCookie}})};
}

test('discovery option routes require authentication and normalize region/provider identifiers', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(`${f.base}/api/discover/options`)).status, 401);
  assert.equal((await fetch(`${f.base}/api/discover`)).status, 401);
  const result = await (await f.get('/api/discover/options?type=series&region=CA')).json();
  assert.deepEqual(result.regions, [{id: 'US', name: 'United States'}, {id: 'CA', name: 'Canada'}]);
  assert.deepEqual(result.providers, [{id: 8, name: 'Example Streaming'}]);
  assert.deepEqual(result.genres, [{id: 18, name: 'Drama'}]);
  assert.equal(f.calls().find(call => call.method === 'providers').options.region, 'CA');
  assert.equal(f.calls().find(call => call.method === 'genres').options.type, 'series');
  assert.equal(JSON.stringify(result).includes('do-not-read-token'), false);
});

test('every TMDB rail excludes shared Emby and ARR ownership and rechecks resolved TV identifiers', async t => {
  const movieRails = {}, seriesRails = {}, names = ['trending', 'popular', 'topRated', 'newReleases'];
  names.forEach((name, index) => {
    movieRails[name] = [media(10), media(20), media(30 + index)];
    seriesRails[name] = [media(110, 'series'), media(120, 'series'), media(130 + index, 'series')];
  });
  const f = await fixture(t, {owned: [{Id: 'shared-movie', Type: 'Movie', Name: 'Localized owned movie', ProviderIds: {Tmdb: '10'}}, {Id: 'shared-series', Type: 'Series', Name: 'Localized owned TV', ProviderIds: {Tvdb: '2110'}}], arrMovies: [{id: 2, title: 'ARR movie', tmdbId: 20}], arrSeries: [{id: 3, title: 'ARR series', tvdbId: 2120}], catalog: {movie: movieRails, series: seriesRails, resolve: {110: 2110, 120: 2120}}});
  const result = await (await f.get('/api/discover')).json();
  assert.equal(result.libraryChecked, true);
  for (const name of names) {
    assert.equal(result.movies.rails[name].length, 1, name);
    assert.equal(result.tv.rails[name].length, 1, name);
    assert.ok(result.movies.rails[name][0].mediaRef);
    assert.ok(result.tv.rails[name][0].mediaRef);
  }
  assert.ok(Object.values(result.tv.rails).flat().every(item => ![2110, 2120].includes(item.tvdbId)));
  assert.ok(f.upstreamCalls.every(url => !url.startsWith('/Users/')));
});

test('unresolved TV cards cannot mint request references', async t => {
  const f = await fixture(t, {catalog: {resolve: {11: null}}});
  const result = await (await f.get('/api/discover?type=series')).json();
  const item = result.tv.rails.trending[0];
  assert.equal(item.requestable, false);
  assert.equal(item.mediaRef, null);
  assert.deepEqual(item.actions, ['view']);
  assert.match(item.requestUnavailableReason, /identifier/);
});

test('filters and refresh reach the adapter while cached personalized results remain user scoped', async t => {
  const f = await fixture(t, {linked: true});
  const a = await (await f.get('/api/discover?type=movie')).json();
  assert.ok(a.movies.rails.inspired.some(item => item.title === 'Personal for a' && item.reason.includes('Private watched a')));
  const bCookie = await f.login('user-b');
  const b = await (await f.get('/api/discover?type=movie', bCookie)).json();
  assert.ok(b.movies.rails.inspired.some(item => item.title === 'Personal for b'));
  assert.equal(JSON.stringify(b).includes('Private watched a'), false);
  await f.get('/api/discover?type=movie');
  assert.equal(f.calls().filter(call => call.method === 'catalog').length, 2);
  const filters = '/api/discover?type=movie&region=CA&provider=8&genre=18&upcoming=1';
  const filtered = await (await f.get(filters)).json();
  assert.deepEqual(filtered.movies.rails.inspired, []);
  const call = f.calls().filter(item => item.method === 'catalog').at(-1);
  assert.deepEqual({type: call.options.type, region: call.options.region, provider: call.options.provider, genre: call.options.genre, upcoming: call.options.includeUpcoming, limit: call.options.limit, lazy: call.options.resolveExternalIds}, {type: 'movie', region: 'CA', provider: 8, genre: 18, upcoming: true, limit: 60, lazy: false});
  const before = f.upstreamCalls.filter(url => url.startsWith('/Items?')).length;
  assert.equal((await f.get(`${filters}&refresh=1`)).status, 200);
  assert.equal(f.calls().filter(item => item.method === 'catalog').at(-1).options.refresh, true);
  assert.ok(f.upstreamCalls.filter(url => url.startsWith('/Items?')).length > before);
  assert.equal((await f.get(`${filters}&refresh=1`)).status, 429);
});

test('configured Emby outage blocks TMDB discovery before fetching candidate feeds', async t => {
  const f = await fixture(t, {embyDown: true});
  const result = await (await f.get('/api/discover?type=movie')).json();
  assert.equal(result.libraryChecked, false);
  assert.equal(result.movies.status, 'unavailable');
  assert.equal(result.tv.status, 'unavailable');
  assert.match(result.movies.message, /Emby library cannot be checked/);
  assert.equal(f.calls().filter(call => call.method === 'catalog').length, 0);
});

test('candidate pages do not share a discovery response-cache entry', async t => {
  const f = await fixture(t);
  await f.get('/api/discover?type=movie&page=1');
  await f.get('/api/discover?type=movie&page=2');
  assert.deepEqual(f.calls().filter(call => call.method === 'catalog').map(call => call.options.page), [1, 2]);
});

test('ARR inventory failure hides the affected catalog while keeping the healthy media type usable',async t=>{
  const f=await fixture(t,{arrMovieStatus:503});
  const result=await(await f.get('/api/discover')).json();
  assert.equal(result.movies.status,'unavailable');
  assert.equal(Object.values(result.movies.rails).flat().length,0);
  assert.match(result.movies.message,/ARR library cannot be checked/);
  assert.equal(result.tv.status,'ready');
  assert.ok(Object.values(result.tv.rails).flat().length>0);
  assert.deepEqual(f.calls().filter(call=>call.method==='catalog').map(call=>call.options.type),['series']);
});
