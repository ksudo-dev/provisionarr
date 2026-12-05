const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {createTmdbDiscovery} = require('../lib/tmdb-discovery');
const {createOwnedMatcher} = require('../lib/owned-media');
const source = fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');

function fixture(t,{configured=true,outage=false,tmdbOutage=false}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'provisionarr-trakt-integration-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const tokenFile=path.join(root,'token');fs.writeFileSync(tokenFile,'fixture-private-token',{mode:0o600});
  const calls=[];
  const raw=id=>({id,name:`Fixture show ${id}`,first_air_date:id===4?'2099-01-01':'2026-01-01',adult:id===5,genres:[{id:id===6?35:18}],genre_ids:[18],external_ids:{tvdb_id:id===8?null:id+300},poster_path:'/real-tmdb.jpg'});
  const tmdbDiscovery=createTmdbDiscovery({tokenFile,now:()=>Date.parse('2026-12-05T00:00:00Z'),request:async({url})=>{
    const request=new URL(url);calls.push(request);
    if(request.pathname.endsWith('/watch/providers'))return {status:200,body:{results:{US:{flatrate:[{provider_id:request.pathname.includes('/7/')?99:8}]}}}};
    if(request.pathname.endsWith('/external_ids'))return {status:200,body:{tvdb_id:Number(request.pathname.split('/')[3])+300}};
    const match=request.pathname.match(/^\/3\/tv\/(\d+)$/);
    if(match)return {status:200,body:raw(Number(match[1]))};
    return tmdbOutage?{status:503,body:{}}:{status:200,body:{results:[raw(1),raw(2),raw(9)],total_pages:1}};
  }});
  const traktDiscovery={configured:()=>configured,catalog:async options=>{
    assert.equal(options.limit,20);
    if(outage)throw new Error('fixture-private-client-id must never be returned');
    return {source:'trakt',fetchedAt:'2026-12-05T00:00:00Z',rawPrivate:'fixture-private-client-id',rails:{traktTrending:[2,3,4,5,6,7].map(tmdbId=>({tmdbId,traktId:900+tmdbId,poster:'https://untrusted.invalid/image'})),traktWatched:[2,8].map(tmdbId=>({tmdbId}))},errors:{}};
  }};
  const context=vm.createContext({Promise,Map,Set,Date,Number,String,Math,Buffer,crypto,tmdbDiscovery,traktDiscovery,createOwnedMatcher,
    runtimeSettings:{discoveryLimit:12},services:{radarr:{library:'movies'},sonarr:{library:'shows'}},
    embyLibrary:async()=>({connected:true,items:[{kind:'series',tvdbId:303,title:'Localized owned title',year:2024}]}),
    api:async()=>({status:200,data:[]}),mapMedia:item=>item,embyInspiredRecommendations:async()=>({items:[]}),discoveryCards:()=>[],mediaType:item=>item.kind,
    unavailableDiscoveryCatalog:message=>({status:'unavailable',message,rails:{}}),
    mediaRefs:new Map(),MAP_LIMITS:{mediaRefs:1000},setBounded:(map,key,value)=>map.set(key,value),titleDetailPath:item=>`#/title/${item.kind}/tmdb/${item.tmdbId}`
  });
  vm.runInContext(source.slice(source.indexOf('function mediaCard(item) {'),source.indexOf('\nfunction proposalFor')),context);
  vm.runInContext(source.slice(source.indexOf('const DISCOVERY_CATEGORIES='),source.indexOf('\nasync function discoveryOptions')),context);
  return {calls,run:(settings={})=>{context.settings={type:'series',region:'US',genre:18,provider:8,includeUpcoming:false,...settings};return vm.runInContext('collectTmdbDiscover({preferences:{}},settings)',context);}};
}

test('Trakt candidates share catalog filters, secondary owned IDs and deduplication before signed cards',async t=>{
  const app=fixture(t),data=await app.run(),rails=data.tv.rails;
  assert.deepEqual(Array.from(rails.traktTrending,item=>item.title),['Fixture show 2']);
  assert.deepEqual(Array.from(rails.traktWatched,item=>item.title),['Fixture show 2','Fixture show 8']);
  assert.deepEqual(Array.from(rails.trending,item=>item.title),['Fixture show 1','Fixture show 2','Fixture show 9']);
  for(const cards of Object.values(rails))assert.equal(new Set(cards.map(item=>item.identity)).size,cards.length);
  assert.ok(rails.traktTrending[0].mediaRef);assert.equal(rails.traktWatched[1].mediaRef,null);assert.equal(rails.traktWatched[1].requestable,false);
  assert.equal(rails.traktTrending[0].detailPath,'#/title/series/tmdb/2');
  assert.match(rails.traktTrending[0].poster,/image.tmdb.org/);
  assert.doesNotMatch(JSON.stringify(data),/private-client-id|private-token|traktId|untrusted.invalid|Fixture show 3|Fixture show 4|Fixture show 5|Fixture show 6|Fixture show 7/);
  assert.ok(data.tv.attribution.trakt);assert.equal(data.source,'tmdb');assert.ok(data.libraryChecked);
  assert.ok(app.calls.filter(call=>/^\/3\/tv\/\d+$/.test(call.pathname)).every(call=>call.searchParams.get('append_to_response')==='external_ids'));
});

test('Upcoming preference is applied to Trakt hydration and adult titles remain excluded',async t=>{
  const data=await fixture(t).run({includeUpcoming:true});
  assert.ok(data.tv.rails.traktTrending.some(item=>item.title==='Fixture show 4'));
  assert.ok(!Object.values(data.tv.rails).flat().some(item=>item.title==='Fixture show 5'));
});

test('Trakt outage leaves TMDB results with sanitized partial warning',async t=>{
  const data=await fixture(t,{outage:true}).run();
  assert.equal(data.tv.status,'partial');assert.ok(data.tv.rails.trending.length);
  assert.match(data.tv.errors.traktTrending,/temporarily unavailable/);
  assert.doesNotMatch(JSON.stringify(data),/private-client-id/);
});

test('Unconfigured Trakt does not add source attribution or errors',async t=>{
  const data=await fixture(t,{configured:false}).run();
  assert.equal(data.tv.attribution.trakt,undefined);assert.equal(data.tv.errors.trakt,undefined);
  assert.equal(data.tv.rails.traktTrending.length,0);assert.ok(data.tv.rails.trending.length);
});

test('Trakt validated results survive a TMDB feed outage as a partial catalog',async t=>{
  const data=await fixture(t,{tmdbOutage:true}).run();
  assert.equal(data.tv.status,'partial');assert.ok(data.tv.rails.traktTrending.length);assert.equal(data.tv.rails.trending.length,0);
});
