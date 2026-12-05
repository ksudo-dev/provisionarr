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
const client={configured:()=>true,category:async options=>{record('category',options);const pages=state().categoryPages?.[options.type]?.[options.category]||[];const items=pages[options.page-1]||[];if(state().unavailable||state().unavailablePage===options.page)return {status:'unavailable',items:[],hasMore:true,nextPage:options.page,errors:{[options.category]:'Provider is temporarily rate limited.'}};return {status:'ready',items,hasMore:options.page<pages.length,nextPage:options.page<pages.length?options.page+1:null,fetchedAt:'2026-12-05T12:00:00.000Z',errors:{}};},hydrate:async(ids,options)=>{record('hydrate',options);const all=Object.values(state().categoryPages?.[options.type]||{}).flat(2);return {items:ids.map(id=>all.find(item=>item.tmdbId===id)).filter(Boolean),failedCount:0};},catalog:async options=>{record('catalog',options);return {source:'tmdb',status:'ready',fetchedAt:'2026-12-05T12:00:00.000Z',rails:state()[options.type],errors:{}};},resolve:async item=>{record('resolve',{id:item.tmdbId});const tvdbId=Object.prototype.hasOwnProperty.call(state().resolve,item.tmdbId)?state().resolve[item.tmdbId]:item.tmdbId+1000;return {...item,tvdbId,requestable:Boolean(tvdbId),requestUnavailableReason:tvdbId?'':'No compatible TV identifier.'};},regions:async()=>({items:[{code:'US',name:'United States'},{code:'CA',name:'Canada'}]}),providers:async options=>{record('providers',options);return {items:[{id:8,name:'Example Streaming'}]};},genres:async options=>{record('genres',options);return {items:[{id:18,name:'Drama'}]};}};
Module._load=function(name,...args){if(name==='./lib/trakt-discovery')return {createTraktDiscovery:()=>client};if(name==='./lib/tmdb-discovery')return {createTmdbDiscovery:()=>client};return original.call(this,name,...args);};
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
  return {base, cookie, login, upstreamCalls,update:values=>{Object.assign(state,values);fs.writeFileSync(stateFile,JSON.stringify(state));}, calls: () => fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [], get: async (url, useCookie = cookie) => fetch(`${base}${url}`, {headers: {cookie: useCookie}})};
}

const items=(start,count=20)=>Array.from({length:count},(_,index)=>media(start+index));
const category=(name='popular',page=1)=>`/api/discover/category?type=movie&category=${name}&page=${page}`;

test('category routes require authentication and reject invalid categories and filters',async t=>{
  const f=await fixture(t);assert.equal((await fetch(`${f.base}${category()}`)).status,401);
  for(const url of [category('invalid'),category('popular',0),'/api/discover/category?category=popular',`${category()}&provider=oops`,`${category()}&region=invalid`])assert.equal((await f.get(url)).status,400);
});

test('sparse owned provider pages refill and buffered overflow is never skipped or repeated',async t=>{
  const pages=[items(1),items(21),items(41),items(61)],owned=items(1).map(item=>({Id:`owned-${item.tmdbId}`,Type:'Movie',Name:item.title,ProviderIds:{Tmdb:String(item.tmdbId)}}));
  const f=await fixture(t,{owned,catalog:{categoryPages:{movie:{popular:pages,traktWatched:pages}}}});
  for(const name of ['popular','traktWatched']){
    const first=await(await f.get(category(name))).json();assert.equal(first.items.length,24);assert.deepEqual(first.items.map(item=>item.identity),items(21,24).map(item=>item.identity));assert.equal(first.nextPage,2);
    const second=await(await f.get(category(name,2))).json();assert.equal(second.items.length,24);assert.deepEqual(second.items.map(item=>item.identity),items(45,24).map(item=>item.identity));
    const third=await(await f.get(category(name,3))).json();assert.equal(third.items.length,12);assert.equal(third.hasMore,false);assert.equal(third.nextPage,null);
    const all=[...first.items,...second.items,...third.items];assert.equal(new Set(all.map(item=>item.identity)).size,60);
  }
  assert.ok(f.calls().filter(call=>call.method==='category').every(call=>call.options.page<=4));
});

test('categories preserve their own ranking, filters and fresh signed request references',async t=>{
  const pages=[items(1),items(21)],f=await fixture(t,{catalog:{categoryPages:{movie:{popular:pages,trending:pages,traktTrending:pages,traktWatched:pages}}}});
  const first=await(await f.get(`${category()}&region=CA&provider=8&genre=18&upcoming=1`)).json();
  const second=await(await f.get(`${category()}&region=CA&provider=8&genre=18&upcoming=1`)).json();assert.deepEqual(first.items.map(item=>item.identity),second.items.map(item=>item.identity));assert.notEqual(first.items[0].mediaRef,second.items[0].mediaRef);
  const other=await(await f.get(category('trending'))).json();assert.equal(other.items[0].identity,first.items[0].identity);
  const settings=f.calls().find(call=>call.method==='category').options;assert.equal(settings.region,'CA');assert.equal(settings.provider,8);assert.equal(settings.genre,18);assert.equal(settings.includeUpcoming,true);
  const home=await(await f.get('/api/discover?type=movie')).json();assert.equal(home.movies.rails.traktTrending.length,12);assert.equal(home.movies.rails.traktWatched.length,12);assert.equal(home.movies.rails.traktTrending[0].identity,home.movies.rails.traktWatched[0].identity);
  assert.ok(first.items.every(item=>item.detailPath&&item.mediaRef));
});

test('bounded empty scans keep continuation and a later page can find eligible titles',async t=>{
  const pages=[items(1),items(21),items(41),items(61)],owned=items(1,60).map(item=>({Id:`owned-${item.tmdbId}`,Type:'Movie',Name:item.title,ProviderIds:{Tmdb:String(item.tmdbId)}}));
  const f=await fixture(t,{owned,catalog:{categoryPages:{movie:{popular:pages}}}});
  const first=await(await f.get(category())).json();assert.equal(first.items.length,0);assert.equal(first.hasMore,true);assert.equal(first.nextPage,2);assert.equal(first.status,'partial');assert.equal(f.calls().filter(call=>call.method==='category').length,3);
  const next=await(await f.get(category('popular',2))).json();assert.equal(next.items.length,20);assert.equal(next.items[0].identity,'movie:tmdb:61');assert.equal(next.hasMore,false);
});

test('failed pages retry their source cursor, and snapshot eviction restarts page one',async t=>{
  const pages=Array.from({length:8},(_,index)=>items(index*20+1)),f=await fixture(t,{catalog:{unavailable:true,categoryPages:{movie:{popular:pages}}}});
  const failed=await(await f.get(category())).json();assert.equal(failed.status,'unavailable');assert.equal(failed.nextPage,1);
  f.update({unavailable:false});const recovered=await(await f.get(category())).json();assert.equal(recovered.items[0].identity,'movie:tmdb:1');assert.equal(recovered.items.length,24);
  for(let page=2;page<=5;page++)assert.equal((await(await f.get(category('popular',page))).json()).page,page);
  const restarted=await(await f.get(category())).json();assert.equal(restarted.items[0].identity,'movie:tmdb:1');assert.doesNotMatch(restarted.message,/no longer cached/);
});

test('category snapshots remain user scoped and concurrent page requests share the scan',async t=>{
  const f=await fixture(t,{catalog:{categoryPages:{movie:{popular:[items(1),items(21)]}}}});
  const responses=await Promise.all([f.get(category()),f.get(category())]);const values=await Promise.all(responses.map(response=>response.json()));assert.deepEqual(values[0].items.map(item=>item.identity),values[1].items.map(item=>item.identity));assert.equal(f.calls().filter(call=>call.method==='category').length,2);
  await f.get(category(),await f.login('user-b'));assert.equal(f.calls().filter(call=>call.method==='category').length,4);
});

test('explicit Retry refills the latest partial page without discarding returned items or its buffer',async t=>{
  const f=await fixture(t,{catalog:{unavailablePage:2,categoryPages:{movie:{popular:[items(1),items(21)]}}}});
  const partial=await(await f.get(category())).json();assert.equal(partial.items.length,20);assert.equal(partial.status,'partial');assert.equal(partial.hasMore,true);
  f.update({unavailablePage:null});const retried=await(await f.get(`${category()}&retry=1`)).json();assert.deepEqual(retried.items.map(item=>item.identity),items(1,24).map(item=>item.identity));assert.notEqual(retried.items[0].mediaRef,partial.items[0].mediaRef);
  const next=await(await f.get(category('popular',2))).json();assert.deepEqual(next.items.map(item=>item.identity),items(25,16).map(item=>item.identity));assert.equal(next.hasMore,false);
  assert.deepEqual(f.calls().filter(call=>call.method==='category').map(call=>call.options.page),[1,2,2]);
});

test('ARR inventory outages block cached category cards and recover without losing the page',async t=>{
  const options={catalog:{categoryPages:{movie:{popular:[items(1),items(21)]}}}};
  const f=await fixture(t,options);
  const ready=await(await f.get(category())).json();assert.equal(ready.items.length,24);
  for(const status of [401,503]){
    options.arrMovieStatus=status;
    const blocked=await(await f.get(category())).json();assert.equal(blocked.status,'unavailable');assert.deepEqual(blocked.items,[]);assert.match(blocked.message,/ARR library cannot be checked/);
  }
  options.arrMovieStatus=200;options.arrMovieMalformed=true;
  assert.deepEqual((await(await f.get(category())).json()).items,[]);
  options.arrMovieMalformed=false;
  const recovered=await(await f.get(category())).json();assert.deepEqual(recovered.items.map(item=>item.identity),ready.items.map(item=>item.identity));
});
