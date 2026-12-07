const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createTmdbDiscovery} = require('../lib/tmdb-discovery');

const DATE = Date.parse('2026-12-05T12:00:00Z');
const movie = (id, extra = {}) => ({id, title: `Example movie ${id}`, release_date: '2026-11-01', genre_ids: [18], vote_average: 8.1, vote_count: 250, poster_path: '/poster.jpg', backdrop_path: '/backdrop.jpg', ...extra});
const series = (id, extra = {}) => ({...movie(id), name: `Example series ${id}`, first_air_date: '2026-11-01', ...extra});
const ok = body => ({status: 200, body, headers: {}});

test('collection adapter uses the existing protected transport and caches only constrained metadata paths', async t => {
  const {client, calls} = fixture(t, url => ok(url.pathname === '/3/movie/1' ? {id: 1, belongs_to_collection: {id: 100}} : {id: 100, name: 'Fixture collection', parts: [{id: 1, title: 'First'}]}));
  assert.equal((await client.collectionData('/3/movie/1')).belongs_to_collection.id, 100);
  const collection = await client.collectionData('/3/collection/100');
  collection.parts.pop();
  assert.equal((await client.collectionData('/3/collection/100')).parts.length, 1);
  assert.equal(calls.length, 2);
  for (const invalid of ['/3/movie/1/credits', '/3/collection/0', '/3/collection/1?api_key=hidden', 'https://example.com/3/movie/1', '/3/movie/../1']) await assert.rejects(client.collectionData(invalid));
  assert.equal(calls.length, 2);
  await client.collectionData('/3/collection/100', {refresh: true});
  await client.collectionData('/3/movie/1', {refresh: true});
  assert.equal(calls.length, 4);
});

test('single-category pages preserve source continuation when filters remove every candidate',async t=>{
  const {client,calls}=fixture(t,url=>ok({results:[movie(Number(url.searchParams.get('page')),{genre_ids:[35]})],total_pages:3}));
  const first=await client.category({type:'movie',category:'trending',genre:18,page:1});assert.equal(first.items.length,0);assert.equal(first.hasMore,true);assert.equal(first.nextPage,2);assert.equal(calls.length,1);
  const last=await client.category({type:'movie',category:'trending',genre:18,page:3});assert.equal(last.hasMore,false);assert.equal(last.nextPage,null);assert.equal(calls.length,2);
  await assert.rejects(client.category({type:'movie',category:'fake'}),/supported discovery/);
});

test('single-category provider failures keep the failed page retryable under backoff',async t=>{
  const {client,calls}=fixture(t,()=>({status:429,body:{secret:'never return'},headers:{'retry-after':'60'}}));
  const result=await client.category({type:'movie',category:'popular',page:2});assert.equal(result.status,'unavailable');assert.equal(result.hasMore,true);assert.equal(result.nextPage,2);assert.match(result.errors.popular,/rate limited/);
  await client.category({type:'movie',category:'popular',page:2,refresh:true});assert.equal(calls.length,1);assert.doesNotMatch(JSON.stringify(result),/secret/);
});

test('permanently removed hydration IDs do not block continuation as transient failures',async t=>{
  const {client}=fixture(t,url=>url.pathname.endsWith('/1')?{status:404,body:{private:'not returned'}}:ok(movie(2)));
  const result=await client.hydrate([1,2],{type:'movie'});assert.deepEqual(result.items.map(item=>item.tmdbId),[2]);assert.equal(result.failedCount,0);assert.ok(result.attribution.tmdb);assert.doesNotMatch(JSON.stringify(result),/private/);
});

test('ranking refresh reuses 24-hour detail validation while reapplying current filters',async t=>{
  const f=fixture(t,()=>ok(movie(1,{genres:[{id:18,name:'Drama'}]})));
  assert.equal((await f.client.hydrate([1],{type:'movie',genre:18})).items.length,1);
  f.advance(16*60*1000);assert.equal((await f.client.hydrate([1],{type:'movie',genre:35,refresh:true})).items.length,0);assert.equal(f.calls.length,1);
  assert.equal((await f.client.hydrate([1],{type:'movie',genre:18,refresh:true})).items.length,1);assert.equal(f.calls.length,1);
  f.advance(24*60*60*1000);await f.client.hydrate([1],{type:'movie'});assert.equal(f.calls.length,2);
});

test('durable movie details normalize metadata without returning raw upstream fields', async t => {
  const {client,calls}=fixture(t,()=>ok(movie(42,{runtime:123,genres:[{id:18,name:'Drama'}],tagline:'A fixture',credits:{cast:[{name:'Actor',character:'Role',profile_path:'/actor.jpg',privateField:'do-not-return'}]},production_companies:[{name:'Studio'}],internal:'do-not-return'})));
  const item=await client.details({type:'movie',id:42});
  assert.equal(item.title,'Example movie 42');assert.equal(item.runtimeMinutes,123);assert.deepEqual(item.genreNames,['Drama']);assert.equal(item.cast[0].profile,'https://image.tmdb.org/t/p/w185/actor.jpg');assert.equal(item.source,'tmdb');assert.equal(item.fetchedAt,new Date(DATE).toISOString());assert.ok(item.attribution.tmdb);assert.equal(item.requestable,true);assert.doesNotMatch(JSON.stringify(item),/do-not-return/);
  assert.equal(calls[0].pathname,'/3/movie/42');assert.equal(calls[0].searchParams.get('append_to_response'),'credits,external_ids');
  await client.details({type:'movie',id:42});assert.equal(calls.length,1);
});

test('movie details expose only verified sanitized collection membership from the existing detail response',async t=>{
  const {client,calls}=fixture(t,url=>ok(movie(Number(url.pathname.split('/').at(-1)),{belongs_to_collection:url.pathname.endsWith('/1')?{id:900,name:'  Fixture collection  ',private:'do-not-return'}:url.pathname.endsWith('/2')?null:{id:-1,name:'Invalid'}})));
  assert.deepEqual((await client.details({type:'movie',id:1})).collection,{id:900,name:'Fixture collection'});
  assert.equal((await client.details({type:'movie',id:2})).collection,null);
  assert.equal((await client.details({type:'movie',id:3})).collection,null);
  assert.equal(calls.length,3);assert.ok(calls.every(url=>!url.pathname.startsWith('/3/collection/')));
});

test('TVDB detail links verify the external ID and preserve specials without conflating IDs', async t => {
  const {client,calls}=fixture(t,url=>url.pathname.startsWith('/3/find/')?ok({tv_results:[{id:42}]}):ok(series(42,{external_ids:{tvdb_id:202,imdb_id:'tt1234'},episode_run_time:[46],seasons:[{season_number:0,name:'Specials',episode_count:2},{season_number:1,name:'Season 1',episode_count:8}]})));
  const item=await client.details({type:'series',source:'tvdb',id:202});assert.equal(item.tmdbId,42);assert.equal(item.tvdbId,202);assert.equal(item.seasons[0].seasonNumber,0);assert.equal(item.runtimeMinutes,46);assert.equal(item.requestable,true);assert.equal(calls[0].searchParams.get('external_source'),'tvdb_id');
  await assert.rejects(client.details({type:'series',source:'tvdb',id:303}),/unavailable/);
});

test('missing TVDB mapping disables detail request eligibility and malformed links never reach transport', async t => {
  const {client,calls}=fixture(t,()=>ok(series(42,{external_ids:{tvdb_id:null}})));
  const item=await client.details({type:'series',id:42});assert.equal(item.requestable,false);assert.match(item.requestUnavailableReason,/TVDB/);
  await assert.rejects(client.details({type:'movie',id:'../42'}));await assert.rejects(client.details({type:'movie',source:'tvdb',id:42}));assert.equal(calls.length,1);
});

function fixture(t, handler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-tmdb-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const tokenFile = path.join(root, 'token');
  fs.writeFileSync(tokenFile, 'synthetic-fixture-token', {mode: 0o600});
  const calls = []; let clock = DATE;
  const client = createTmdbDiscovery({tokenFile, now: () => clock, request: async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.themoviedb.org');
    assert.equal(url.username, '');
    assert.equal(url.password, '');
    assert.equal(url.searchParams.has('api_key'), false);
    assert.equal(request.headers.Authorization, 'Bearer synthetic-fixture-token');
    calls.push(url);
    return handler(url, request);
  }});
  return {client, calls, tokenFile, advance: milliseconds => {clock += milliseconds;}};
}

test('genuine trending and date-bounded discovery rails retain distinct source queries', async t => {
  const {client, calls} = fixture(t, url => ok({results: [movie(1), movie(2, {release_date: '1990-01-01'}), movie(3, {release_date: '2099-01-01'}), movie(4, {adult: true})]}));
  const result = await client.catalog({type: 'movie', region: 'US', limit: 12});
  assert.equal(result.status, 'ready');
  assert.equal(result.fetchedAt, new Date(DATE).toISOString());
  assert.deepEqual(result.rails.trending.map(item => item.tmdbId), [1, 2]);
  assert.deepEqual(result.rails.newReleases.map(item => item.tmdbId), [1]);
  assert.ok(calls.some(url => url.pathname === '/3/trending/movie/week'));
  const discover = calls.filter(url => url.pathname === '/3/discover/movie');
  assert.deepEqual(discover.map(url => url.searchParams.get('sort_by')).sort(), ['popularity.desc', 'primary_release_date.desc', 'vote_average.desc']);
  const recent = discover.find(url => url.searchParams.has('primary_release_date.gte'));
  assert.equal(recent.searchParams.get('primary_release_date.gte'), '2026-09-06');
  assert.equal(recent.searchParams.get('primary_release_date.lte'), '2026-12-05');
  assert.equal(recent.searchParams.get('vote_count.gte'), '5');
  assert.equal(discover.find(url => url.searchParams.get('sort_by') === 'vote_average.desc').searchParams.get('vote_count.gte'), '200');
  const item = result.rails.trending[0];
  assert.equal(item.identity, 'movie:tmdb:1');
  assert.equal(item.arrId, undefined);
  assert.equal(item.backdrop, 'https://image.tmdb.org/t/p/w1280/backdrop.jpg');
  assert.equal(item.requestable, true);
});

test('provider-filtered trending checks regional subscription availability instead of relabeling popularity', async t => {
  const {client, calls} = fixture(t, url => {
    if (url.pathname.endsWith('/watch/providers')) {
      const id = Number(url.pathname.split('/')[3]);
      return ok({results: id === 1 ? {US: {flatrate: [{provider_id: 8}]}} : id === 2 ? {CA: {flatrate: [{provider_id: 8}]}} : {US: {rent: [{provider_id: 8}]}}});
    }
    return ok({results: [movie(1), movie(2), movie(3)]});
  });
  const result = await client.catalog({type: 'movie', region: 'US', provider: 8});
  assert.deepEqual(result.rails.trending.map(item => item.tmdbId), [1]);
  const trending = calls.find(url => url.pathname.includes('/trending/'));
  assert.equal(trending.searchParams.has('with_watch_providers'), false);
  for (const url of calls.filter(url => url.pathname.includes('/discover/'))) {
    assert.equal(url.searchParams.get('with_watch_providers'), '8');
    assert.equal(url.searchParams.get('watch_region'), 'US');
    assert.equal(url.searchParams.get('with_watch_monetization_types'), 'flatrate');
  }
});

test('TV IDs resolve separately, cache across rails, and never masquerade as ARR IDs', async t => {
  const {client, calls} = fixture(t, url => url.pathname.endsWith('/external_ids') ? ok({tvdb_id: url.pathname.includes('/10/') ? 501 : null, imdb_id: 'tt1234567'}) : ok({results: [series(10), series(20)]}));
  const result = await client.catalog({type: 'series', region: 'US'});
  assert.equal(result.rails.trending[0].tmdbId, 10);
  assert.equal(result.rails.trending[0].tvdbId, 501);
  assert.equal(result.rails.trending[0].identity, 'series:tmdb:10');
  assert.equal(result.rails.trending[0].arrId, undefined);
  assert.equal(result.rails.trending[0].requestable, true);
  assert.equal(result.rails.trending[1].requestable, false);
  assert.equal(calls.filter(url => url.pathname.endsWith('/external_ids')).length, 2);
});

test('large candidate rails paginate and allow lazy TV resolution', async t => {
  const {client, calls} = fixture(t, url => {
    if (url.pathname.endsWith('/external_ids')) return ok({tvdb_id: 900});
    const page = Number(url.searchParams.get('page'));
    return ok({results: Array.from({length: 20}, (_, index) => series((page - 1) * 20 + index + 1)), total_pages: 3});
  });
  const result = await client.catalog({type: 'series', limit: 60, resolveExternalIds: false});
  assert.ok(Object.values(result.rails).every(items => items.length === 60));
  assert.equal(calls.length, 12);
  assert.equal(calls.some(url => url.pathname.endsWith('/external_ids')), false);
  const resolved = await client.resolve(result.rails.trending[0]);
  assert.equal(resolved.tvdbId, 900);
  assert.equal(resolved.requestable, true);
});

test('cache retains source freshness and separates region, provider and feed keys', async t => {
  const {client, calls, advance} = fixture(t, url => url.pathname.startsWith('/3/watch/providers/') ? ok({results: [{provider_id: 8, provider_name: 'Example Streaming', logo_path: '/provider.png', display_priorities: {US: 1}}]}) : ok({results: [movie(1)]}));
  const first = await client.catalog({type: 'movie'});
  advance(1000);
  const cached = await client.catalog({type: 'movie'});
  assert.equal(calls.length, 4);
  assert.equal(cached.fetchedAt, first.fetchedAt);
  await client.providers({type: 'movie', region: 'US'});
  await client.providers({type: 'movie', region: 'US'});
  await client.providers({type: 'movie', region: 'CA'});
  assert.equal(calls.length, 6);
  advance(15 * 60 * 1000);
  const fresh = await client.catalog({type: 'movie'});
  assert.notEqual(fresh.fetchedAt, first.fetchedAt);
  assert.equal(calls.length, 10);
  await client.providers({type: 'movie', region: 'US'});
  assert.equal(calls.length, 10);
});

test('provider, genre and region metadata use documented endpoints and sanitized shapes', async t => {
  const {client} = fixture(t, url => {
    if (url.pathname.includes('/genre/')) return ok({genres: [{id: 18, name: 'Drama'}, {id: -1, name: 'Bad'}]});
    if (url.pathname.endsWith('/regions')) return ok({results: [{iso_3166_1: 'US', english_name: 'United States'}, {iso_3166_1: 'bad'}]});
    return ok({results: [{provider_id: 8, provider_name: 'Example', logo_path: 'https://evil.example/logo.png'}]});
  });
  assert.deepEqual((await client.genres({type: 'series'})).items, [{id: 18, name: 'Drama'}]);
  assert.deepEqual((await client.regions()).items, [{code: 'US', name: 'United States'}]);
  assert.equal((await client.providers({type: 'movie', region: 'US'})).items[0].logo, null);
  await assert.rejects(() => client.catalog({type: 'movie', provider: '8&api_key=bad'}), /valid discovery filter/);
  await assert.rejects(() => client.catalog({type: 'movie', region: 'US/elsewhere'}), /two-letter region/);
});

test('missing or readable-by-others credentials never reach a transport', async t => {
  const absent = createTmdbDiscovery();
  assert.equal(absent.configured(), false);
  assert.equal((await absent.catalog({type: 'movie'})).status, 'unavailable');
  const {client, tokenFile, calls} = fixture(t, () => {throw new Error('must not call');});
  fs.chmodSync(tokenFile, 0o644);
  const result = await client.catalog({type: 'movie'});
  assert.equal(result.status, 'unavailable');
  assert.equal(calls.length, 0);
  assert.ok(Object.values(result.errors).every(message => /credential is unavailable/.test(message)));
  assert.equal(JSON.stringify(result).includes('synthetic-fixture-token'), false);
});

test('429 responses establish backoff without exposing provider error bodies', async t => {
  let limited = true;
  const {client, calls, advance} = fixture(t, () => limited ? {status: 429, body: {message: 'sensitive-provider-diagnostic'}, headers: {'retry-after': '60'}} : ok({results: []}));
  await assert.rejects(() => client.providers({type: 'movie'}), error => error.code === 'TMDB_RATE_LIMITED' && !error.message.includes('diagnostic'));
  await assert.rejects(() => client.providers({type: 'series'}), error => error.code === 'TMDB_RATE_LIMITED');
  assert.equal(calls.length, 1);
  advance(61000); limited = false;
  assert.equal((await client.providers({type: 'series'})).status, 'ready');
  assert.equal(calls.length, 2);
});

test('provider failures remain partial, do not masquerade as trending, and sanitize transport errors', async t => {
  const {client} = fixture(t, url => {
    if (url.pathname.includes('/trending/')) throw new Error('sensitive fixture failure');
    return ok({results: [movie(1)]});
  });
  const result = await client.catalog({type: 'movie'});
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.rails.trending, []);
  assert.equal(result.rails.popular.length, 1);
  assert.equal(JSON.stringify(result).includes('sensitive fixture failure'), false);
});

test('upstream concurrency is bounded during provider matching and TV lookups', async t => {
  let active = 0, maximum = 0;
  const {client} = fixture(t, async url => {
    active++; maximum = Math.max(active, maximum);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (url.pathname.endsWith('/external_ids')) return ok({tvdb_id: 1000 + Number(url.pathname.split('/')[3])});
    if (url.pathname.endsWith('/watch/providers')) return ok({results: {US: {flatrate: [{provider_id: 8}]}}});
    return ok({results: Array.from({length: 12}, (_, index) => series(index + 1))});
  });
  const result = await client.catalog({type: 'series', provider: 8});
  assert.equal(result.status, 'ready');
  assert.ok(maximum > 1 && maximum <= 4, `observed concurrency ${maximum}`);
});

test('explicit refresh updates feeds without refetching TV identifiers or provider metadata', async t => {
  const {client, calls, advance} = fixture(t, url => {
    if (url.pathname.endsWith('/external_ids')) return ok({tvdb_id: 100});
    if (url.pathname.startsWith('/3/watch/providers/')) return ok({results: []});
    return ok({results: [series(1)]});
  });
  const initial = await client.catalog({type: 'series'});
  await client.providers({type: 'series'});
  assert.equal(calls.length, 6);
  advance(1000);
  const refreshed = await client.catalog({type: 'series', refresh: true});
  await client.providers({type: 'series'});
  assert.equal(calls.length, 10);
  assert.notEqual(initial.fetchedAt, refreshed.fetchedAt);
  assert.equal(calls.filter(url => url.pathname.endsWith('/external_ids')).length, 1);
});

test('partial pagination retains valid candidates and reports partial status for every affected rail', async t => {
  const {client} = fixture(t, url => {
    if (Number(url.searchParams.get('page')) > 1) throw new Error('page outage');
    return ok({results: Array.from({length: 20}, (_, index) => movie(index + 1)), total_pages: 3});
  });
  const result = await client.catalog({type: 'movie', limit: 60});
  assert.equal(result.status, 'partial');
  assert.equal(Object.keys(result.errors).length, 4);
  assert.ok(Object.values(result.rails).every(items => items.length === 20));
});

test('oversized responses and redirects are rejected without returning provider payloads', async t => {
  for (const mode of ['oversized', 'redirect']) {
    const {client, calls} = fixture(t, () => mode === 'oversized' ? ok({results: [], padding: 'x'.repeat(2 * 1024 * 1024)}) : {status: 302, body: {message: 'private provider payload'}, headers: {location: 'https://elsewhere.example'}});
    const result = await client.catalog({type: 'movie'});
    assert.equal(result.status, 'unavailable');
    assert.equal(calls.length, 4);
    assert.equal(JSON.stringify(result).includes('private provider payload'), false);
    assert.equal(JSON.stringify(result).includes('elsewhere.example'), false);
  }
});

test('Exact-ID hydration bounds work, skips cast, retains cache and rejects mismatched identities',async t=>{
  const {client,calls}=fixture(t,url=>ok(movie(Number(url.pathname.split('/').pop()),{genres:[{id:18}]})));
  const first=await client.hydrate(Array.from({length:50},(_,i)=>i+1),{type:'movie',genre:18});
  assert.equal(first.items.length,30);assert.equal(calls.length,30);
  assert.ok(calls.every(url=>!url.searchParams.has('append_to_response')));
  await client.hydrate([1,2,2],{type:'movie'});assert.equal(calls.length,30);
  const mismatch=fixture(t,()=>ok(movie(999,{genres:[{id:18}]})));
  const failed=await mismatch.client.hydrate([1],{type:'movie'});assert.equal(failed.items.length,0);assert.equal(failed.failedCount,1);
});

test('Hydration stops scheduling later batches when its time budget is exhausted',async t=>{
  let app;
  app=fixture(t,url=>{app.advance(13000);return ok(movie(Number(url.pathname.split('/').pop()),{genres:[{id:18}]}));});
  const result=await app.client.hydrate([1,2,3,4,5,6],{type:'movie'});
  assert.equal(app.calls.length,4);assert.equal(result.items.length,4);assert.equal(result.failedCount,2);
});
