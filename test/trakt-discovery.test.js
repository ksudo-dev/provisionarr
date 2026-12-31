const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createTraktDiscovery} = require('../lib/trakt-discovery');

const DATE = Date.parse('2026-12-05T12:00:00Z');
const raw = (id, extra = {}) => ({title: `Example ${id}`, year: 2026, ids: {tmdb: id, trakt: id + 1000, tvdb: id + 2000, imdb: `tt${id}`}, released: '2026-11-01', first_aired: '2026-11-01T21:00:00Z', overview: 'Fixture overview', rating: 8.2, votes: 200, genres: ['drama'], ...extra});
const ok = body => ({status: 200, body, headers: {}});

function fixture(t, handler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-trakt-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const clientIdFile = path.join(root, 'client-id');
  fs.writeFileSync(clientIdFile, 'synthetic-fixture-client-id', {mode: 0o600});
  const calls = []; let clock = DATE;
  const client = createTraktDiscovery({clientIdFile, now: () => clock, request: async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.trakt.tv');assert.equal(url.username, '');assert.equal(url.password, '');
    assert.match(url.pathname, /^\/(movies|shows)\/(trending|watched\/weekly)$/);
    assert.equal(request.headers['trakt-api-key'], 'synthetic-fixture-client-id');assert.equal(request.headers['trakt-api-version'], '2');assert.equal(request.headers['User-Agent'], 'Provisionarr/1.0.0');assert.equal(request.headers.accept, 'application/json');
    assert.equal(request.headers.Authorization, undefined);assert.equal(url.searchParams.has('api_key'), false);assert.equal(url.searchParams.get('extended'), 'full');
    calls.push(url);return handler(url, request);
  }});
  return {client, calls, clientIdFile, advance: milliseconds => {clock += milliseconds;}};
}

test('public trending and weekly watched normalize typed IDs without images or private data', async t => {
  const f = fixture(t, url => ok([{[url.pathname.startsWith('/shows') ? 'show' : 'movie']: raw(12, {images:{poster:'https://forbidden/image'},privateField:'private-payload'})}]));
  const movie = await f.client.catalog({type:'movie'}), series = await f.client.catalog({type:'series',limit:25,page:2});
  assert.deepEqual(f.calls.map(url=>url.pathname),['/movies/trending','/movies/watched/weekly','/shows/trending','/shows/watched/weekly']);
  assert.equal(movie.status,'ready');assert.equal(movie.fetchedAt,new Date(DATE).toISOString());assert.equal(movie.attribution.traktUrl,'https://trakt.tv');
  const item = movie.rails.traktTrending[0];assert.equal(item.identity,'movie:tmdb:12');assert.equal(item.tvdbId,null);assert.equal(item.releaseDate,'2026-11-01');assert.equal(item.requestable,false);assert.equal(item.rating,8.2);assert.deepEqual(item.genreNames,['drama']);
  const show = series.rails.traktWatched[0];assert.equal(show.identity,'series:tmdb:12');assert.equal(show.tvdbId,2012);assert.equal(show.serviceId,'sonarr');assert.equal(show.releaseDate,'2026-11-01T21:00:00Z');assert.equal(f.calls[2].searchParams.get('limit'),'25');assert.equal(f.calls[2].searchParams.get('page'),'2');
  assert.doesNotMatch(JSON.stringify([movie,series]),/forbidden|private-payload|synthetic-fixture-client-id|images|poster/);
});

test('unrouteable IDs and malformed titles are dropped, duplicates retain provider order', async t => {
  const f=fixture(t,()=>ok([{movie:raw(2)},{movie:raw(2,{title:'Duplicate'})},{movie:raw(3,{ids:{trakt:3}})},{movie:raw(-4)},{movie:raw(5,{title:' '})},{show:raw(6)},{movie:raw(7,{rating:null,year:null,released:'invalid',ids:{tmdb:7,imdb:'bad',tvdb:999}})}]));
  const result=await f.client.catalog({type:'movie'});
  assert.deepEqual(result.rails.traktTrending.map(item=>item.tmdbId),[2,7]);assert.equal(result.rails.traktTrending[0].title,'Example 2');
  const last=result.rails.traktTrending[1];assert.equal(last.rating,null);assert.equal(last.year,null);assert.equal(last.releaseDate,null);assert.equal(last.imdbId,null);assert.equal(last.tvdbId,null);
});

test('cache retains source timestamp, separates feed options and cannot be mutated by consumers', async t => {
  const f=fixture(t,()=>ok([{movie:raw(1)}]));
  const first=await f.client.catalog({type:'movie'});first.rails.traktTrending[0].title='Changed';first.rails.traktTrending[0].genreNames.push('changed');
  f.advance(5000);const cached=await f.client.catalog({type:'movie'});assert.equal(f.calls.length,2);assert.equal(cached.fetchedAt,new Date(DATE).toISOString());assert.equal(cached.rails.traktTrending[0].title,'Example 1');assert.deepEqual(cached.rails.traktTrending[0].genreNames,['drama']);
  await f.client.catalog({type:'movie',page:2});await f.client.catalog({type:'movie',limit:25});assert.equal(f.calls.length,6);
  await f.client.catalog({type:'movie',refresh:true});assert.equal(f.calls.length,8);f.advance(900001);await f.client.catalog({type:'movie'});assert.equal(f.calls.length,10);
});

test('concurrent duplicate requests share work and all feed requests have bounded concurrency', async t => {
  let active=0,peak=0;
  const f=fixture(t,async()=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,8));active--;return ok([{movie:raw(1)}]);});
  await Promise.all([f.client.catalog({type:'movie'}),f.client.catalog({type:'movie'}),f.client.catalog({type:'movie',page:2}),f.client.catalog({type:'movie',page:3})]);
  assert.equal(f.calls.length,6);assert.equal(peak,2);
});

test('429 backoff applies across feeds and refresh, honors Retry-After, and hides raw errors', async t => {
  let limited=true;
  const f=fixture(t,()=>limited?{status:429,headers:{'retry-after':'120'},body:{error:'synthetic-fixture-client-id private-provider-body'}}:ok([{movie:raw(1)}]));
  const first=await f.client.catalog({type:'movie'});assert.equal(first.status,'unavailable');assert.ok(Object.values(first.errors).every(message=>/rate limited/.test(message)));const count=f.calls.length;
  f.advance(60000);await f.client.catalog({type:'series',refresh:true});await f.client.catalog({type:'movie',refresh:true});assert.equal(f.calls.length,count);
  limited=false;f.advance(60001);assert.equal((await f.client.catalog({type:'movie',refresh:true})).status,'ready');assert.equal(f.calls.length,count+2);assert.doesNotMatch(JSON.stringify(first),/private-provider-body|synthetic-fixture-client-id/);
});

test('provider failures produce honest partial rails with sanitized errors', async t => {
  const f=fixture(t,url=>{if(url.pathname.endsWith('/trending'))throw new Error('secret https://private/?token=synthetic-fixture-client-id');return ok([{movie:raw(5)}]);});
  const result=await f.client.catalog({type:'movie'});assert.equal(result.status,'partial');assert.deepEqual(result.rails.traktTrending,[]);assert.equal(result.rails.traktWatched[0].tmdbId,5);assert.deepEqual(Object.keys(result.errors),['traktTrending']);assert.doesNotMatch(JSON.stringify(result),/secret|token|private|synthetic-fixture/);
});

test('missing and unsafe credential files never reach transport or expose paths', async t => {
  let calls=0;const missing=createTraktDiscovery({request:()=>{calls++;}});assert.equal(missing.configured(),false);assert.equal((await missing.catalog({type:'movie'})).status,'unavailable');
  const f=fixture(t,()=>{calls++;return ok([]);});fs.chmodSync(f.clientIdFile,0o644);const result=await f.client.catalog({type:'movie'});assert.equal(result.status,'unavailable');assert.equal(f.client.configured(),true);assert.equal(calls,0);assert.match(result.errors.traktTrending,/credential/);assert.doesNotMatch(JSON.stringify(result),/provisionarr-trakt|client-id|synthetic-fixture/);
  fs.chmodSync(f.clientIdFile,0o600);fs.writeFileSync(f.clientIdFile,'invalid\nheader');await f.client.catalog({type:'movie'});assert.equal(calls,0);
});

test('redirects, non-array and oversized provider responses are rejected', async t => {
  for(const response of [{status:302,headers:{location:'https://private/'},body:[]},ok({error:'private-body'}),ok([{movie:raw(1,{overview:'x'.repeat(2*1024*1024)})}])]){
    const f=fixture(t,()=>response);const result=await f.client.catalog({type:'movie'});assert.equal(result.status,'unavailable');assert.deepEqual(result.rails,{traktTrending:[],traktWatched:[]});assert.doesNotMatch(JSON.stringify(result),/private/);
  }
});

test('empty feeds remain empty and invalid types never reach transport', async t => {
  const f=fixture(t,()=>ok([]));assert.equal((await f.client.catalog({type:'movie'})).status,'empty');await assert.rejects(f.client.catalog({type:'movies'}),/Choose movies/);assert.equal(f.calls.length,2);
});

test('category pagination follows provider headers rather than normalized survivors',async t=>{
  const f=fixture(t,()=>({status:200,headers:{'x-pagination-page-count':'3'},body:[{movie:raw(1,{ids:{trakt:1}})}]}));
  const first=await f.client.category({type:'movie',category:'traktWatched',page:1});assert.equal(first.items.length,0);assert.equal(first.hasMore,true);assert.equal(first.nextPage,2);assert.equal(f.calls.length,1);assert.equal(f.calls[0].pathname,'/movies/watched/weekly');
  const last=await f.client.category({type:'movie',category:'traktWatched',page:3});assert.equal(last.hasMore,false);assert.equal(last.nextPage,null);
  await assert.rejects(f.client.category({type:'movie',category:'popular'}),/supported discovery/);
});

test('hung transports time out, abort both requests and release the concurrency slots', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const signals=[];let hanging=true;
  const f=fixture(t,(_url,request)=>{signals.push(request.signal);return hanging?new Promise(()=>{}):ok([]);});
  const pending=f.client.catalog({type:'movie'});
  await new Promise(setImmediate);assert.equal(signals.length,2);t.mock.timers.tick(10001);
  const result=await pending;assert.equal(result.status,'unavailable');assert.ok(signals.every(signal=>signal.aborted));
  hanging=false;assert.equal((await f.client.catalog({type:'movie'})).status,'empty');assert.equal(f.calls.length,4);
});

test('feed cache evicts old keys instead of growing without bound', async t => {
  const f=fixture(t,()=>ok([{movie:raw(1)}]));
  for(let page=1;page<=65;page++)await f.client.catalog({type:'movie',page});
  assert.equal(f.calls.length,130);await f.client.catalog({type:'movie',page:65});assert.equal(f.calls.length,130);
  await f.client.catalog({type:'movie',page:1});assert.equal(f.calls.length,132);
});
