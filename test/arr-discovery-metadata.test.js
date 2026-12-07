const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {createTmdbDiscovery}=require('../lib/tmdb-discovery');
const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
const code=source.slice(source.indexOf('const arrDiscoveryMetadataCache='),source.indexOf('async function categorySourcePage('));

function fixture(t,{arr=()=>[],catalog={},clock=Date,onCatalog=()=>{}}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'provisionarr-arr-discovery-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const tokenFile=path.join(root,'token');fs.writeFileSync(tokenFile,'fixture-token',{mode:0o600});
  const events=[],calls=[];
  const tmdbDiscovery=createTmdbDiscovery({tokenFile,now:()=>Date.parse('2026-12-05T00:00:00Z'),request:async({url})=>{
    const target=new URL(url),id=Number(target.pathname.split('/')[3]);events.push(`tmdb:${id}`);onCatalog();
    if(target.pathname.endsWith('/watch/providers'))return {status:200,body:{results:{US:{flatrate:[{provider_id:id===4?99:8}]}}}};
    return {status:200,body:{id,title:`TMDB movie ${id}`,name:`TMDB show ${id}`,release_date:'2026-01-01',first_air_date:'2026-01-01',overview:'TMDB overview',poster_path:'/tmdb.jpg',genres:[{id:18,name:'Drama'}],external_ids:{tvdb_id:id+100},...catalog[id]}};
  }});
  const services={radarr:{id:'radarr',search:'/api/v3/movie/lookup'},sonarr:{id:'sonarr',search:'/api/v3/series/lookup'}};
  const context=vm.createContext({Buffer,Date:clock,AbortSignal,Promise,Map,Set,Number,String,Math,url:require('node:url'),services,tmdbDiscovery,api:async(service,endpoint,method,body,timeoutMs,signal)=>{
    assert.equal(method,'GET','lookup does not perform upstream writes');assert.equal(body,undefined);assert.ok(timeoutMs>0&&timeoutMs<=2000);assert.ok(signal instanceof AbortSignal);const target=new URL(endpoint,'http://fixture'),term=target.searchParams.get('term');calls.push({service:service.id,endpoint,term});events.push(`arr:${term}`);return {status:200,data:await arr(service.id,term,signal)};
  }});
  vm.runInContext(code,context);
  return {events,calls,run:async(candidates,settings={})=>{context.candidates=candidates;context.settings={type:'movie',region:'US',includeUpcoming:false,...settings};return vm.runInContext('hydrateTraktCandidates(candidates,settings)',context);}};
}

test('exact Radarr lookup supplies safe preferred metadata with cached refresh',async t=>{
  const f=fixture(t,{arr:()=>[{tmdbId:1,id:100,title:'Radarr title',year:2025,overview:'ARR overview',ratings:{tmdb:{value:7.4}},genres:['Drama'],images:[{coverType:'poster',remoteUrl:'https://image.tmdb.org/t/p/original/arr.jpg'},{coverType:'fanart',remoteUrl:'https://image.tmdb.org/t/p/original/background.jpg'}],path:'/private/library',apiKey:'SECRET'}]});
  const result=await f.run([{tmdbId:1}]);assert.ok(f.events.includes('arr:tmdb:1'));assert.ok(f.events.includes('tmdb:1'));
  const item=result.items[0];assert.equal(item.title,'Radarr title');assert.equal(item.overview,'ARR overview');assert.equal(item.year,2025);assert.equal(item.rating,7.4);assert.match(item.poster,/arr.jpg$/);assert.match(item.backdrop,/background.jpg$/);assert.equal(item.identity,'movie:tmdb:1');assert.equal(item.requestable,true);assert.equal(item.arrId,undefined);assert.doesNotMatch(JSON.stringify(result),/private|SECRET/);
  await f.run([{tmdbId:1}],{refresh:true});assert.equal(f.calls.length,1);assert.equal(f.events.filter(event=>event.startsWith('tmdb:')).length,1);
});

test('Sonarr uses TVDB exact matching and never borrows a same-title or conflicting provider result',async t=>{
  const f=fixture(t,{arr:(_service,term)=>term==='tvdb:101'?[{tvdbId:999,tmdbId:1,title:'Wrong same-title match'},{tvdbId:101,tmdbId:1,title:'Sonarr title',images:[{coverType:'poster',remoteUrl:'https://artworks.thetvdb.com/banners/poster.jpg'}]}]:[{tvdbId:102,tmdbId:999,title:'Conflicting IDs'}]});
  const result=await f.run([{tmdbId:1,tvdbId:101},{tmdbId:2,tvdbId:102}],{type:'series'});
  assert.equal(result.items[0].title,'Sonarr title');assert.equal(result.items[0].tvdbId,101);assert.equal(result.items[1].title,'TMDB show 2');assert.deepEqual(f.calls.map(call=>call.term),['tvdb:101','tvdb:102']);assert.ok(f.calls.every(call=>call.endpoint.startsWith('/api/v3/series/lookup?')));
});

test('TMDB still enforces adult, release, numeric genre and regional provider filters after ARR lookup',async t=>{
  const f=fixture(t,{arr:(_service,term)=>[{tmdbId:Number(term.split(':')[1]),title:'ARR metadata',year:2026,overview:'ARR overview'}],catalog:{1:{adult:true},2:{release_date:'2099-01-01'},3:{genres:[{id:35,name:'Comedy'}]}}});
  const result=await f.run([1,2,3,4,5].map(tmdbId=>({tmdbId})),{genre:18,provider:8});assert.deepEqual(Array.from(result.items,item=>item.tmdbId),[5]);assert.equal(f.calls.length,5);
  const upcoming=await f.run([{tmdbId:2}],{includeUpcoming:true});assert.equal(upcoming.items.length,1);
});

test('outage backoff avoids per-title request storms while TMDB fallback remains usable',async t=>{
  const f=fixture(t,{arr:()=>{throw new Error('SECRET private service URL');}});
  const result=await f.run(Array.from({length:20},(_,index)=>({tmdbId:index+1})));assert.equal(result.items.length,20);assert.ok(f.calls.length<=2);assert.doesNotMatch(JSON.stringify(result),/SECRET|private/);
});

test('missing fields and unsafe artwork fall back without leaking internal ARR URLs',async t=>{
  const f=fixture(t,{arr:()=>[{tmdbId:1,title:'ARR title',images:[{coverType:'poster',remoteUrl:'http://private/image?apikey=SECRET'},{coverType:'fanart',remoteUrl:'https://image.tmdb.org/t/p/original/a.jpg?token=SECRET'},{coverType:'poster',remoteUrl:'https://image.tmdb.org:444/p.jpg'}],remotePoster:['https://user:SECRET','image.tmdb.org/p.jpg'].join('@')}]});
  const result=await f.run([{tmdbId:1}]);assert.equal(result.items[0].title,'ARR title');assert.equal(result.items[0].overview,'TMDB overview');assert.equal(result.items[0].poster,'https://image.tmdb.org/t/p/w500/tmdb.jpg');assert.doesNotMatch(JSON.stringify(result),/SECRET|private/);
});

test('concurrent requests coalesce exact lookups and ambiguous exact matches fall back',async t=>{
  const f=fixture(t,{arr:async()=>{await new Promise(resolve=>setTimeout(resolve,5));return [{tmdbId:1,title:'Duplicate one'},{tmdbId:1,title:'Duplicate two'}];}});
  const [a,b]=await Promise.all([f.run([{tmdbId:1}]),f.run([{tmdbId:1}])]);assert.equal(f.calls.length,1);assert.equal(a.items[0].title,'TMDB movie 1');assert.equal(b.items[0].title,'TMDB movie 1');
});

test('catalog validation starts while preferred ARR metadata is still pending',async t=>{
  let release;const waiting=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,{arr:async()=>{await waiting;return [{tmdbId:1,title:'Preferred ARR title'}];},onCatalog:()=>release()});
  const result=await f.run([{tmdbId:1}]);
  assert.equal(result.items[0].title,'Preferred ARR title');
});

test('one shared deadline skips queued slow lookups while retaining validated fallback',async t=>{
  let at=10000;class Clock extends Date{static now(){return at;}}
  const f=fixture(t,{clock:Clock,arr:async(_service,term)=>{await Promise.resolve();at+=2100;return [{tmdbId:Number(term.split(':')[1]),title:'ARR title'}];}});
  const result=await f.run(Array.from({length:30},(_,index)=>({tmdbId:index+1})));
  assert.equal(f.calls.length,2,'deadline must not restart for each queued title');
  assert.equal(result.items.length,30);
  assert.equal(result.items[2].title,'TMDB movie 3');
});

test('a stalled preferred lookup aborts within its shared budget and leaves no stuck queue',async t=>{
  let aborted=0;
  const f=fixture(t,{arr:(_service,_term,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted++;reject(signal.reason);},{once:true}))});
  const keepAlive=setTimeout(()=>{},5000);t.after(()=>clearTimeout(keepAlive));
  const start=Date.now(),result=await f.run(Array.from({length:30},(_,index)=>({tmdbId:index+1})));
  assert.ok(Date.now()-start<4000,'thirty stalled lookups must not run thirty separate timeouts');
  assert.equal(aborted,2);assert.equal(f.calls.length,2);assert.equal(result.items.length,30);
  await f.run([{tmdbId:31}]);assert.equal(f.calls.length,2,'outage backoff survives aborted enrichment');
});
