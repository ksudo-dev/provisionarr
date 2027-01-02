const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');

const movie = {Id:'movie-1',Type:'Movie',Name:'Owned movie',ProductionYear:2021,Overview:'Emby overview',ProviderIds:{Tmdb:'101'},RunTimeTicks:72000000000,Genres:['Drama'],People:[{Type:'Actor',Name:'Actor',Role:'Character'}],OfficialRating:'PG',UserData:{Played:true},Path:'/private/media/movie.mkv',MediaSources:[{Path:'/private/media/movie.mkv',Size:123456,DirectStreamUrl:'http://private/token=SECRET',MediaStreams:[{Type:'Video',Codec:'hevc',Width:1920,Height:1080},{Type:'Audio',Codec:'aac'}]}]};
const series = {Id:'series-1',Type:'Series',Name:'Owned show',ProviderIds:{Tvdb:'202'},Path:'/private/media/show'};
const episodes = [{Id:'episode-1',Type:'Episode',ParentIndexNumber:1,IndexNumber:1,Name:'First',Path:'/private/media/show/one.mkv',MediaSources:[{Path:'/private/media/show/one.mkv',Size:9876}]},{Id:'episode-2',Type:'Episode',ParentIndexNumber:1,IndexNumber:2,Name:'Missing',LocationType:'Virtual',UserData:{Played:true}}];

async function fixture(t, options = {}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'provisionarr-titles-')),calls=[];
  const owned=options.owned||[movie,series],arrMovies=options.arrMovies||[],arrSeries=options.arrSeries||[];
  const upstream=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://fixture'),call={method:req.method,url:req.url,startedAt:performance.now()};calls.push(call);res.setHeader('content-type','application/json');
    const send=value=>{const finish=()=>{call.finishedAt=performance.now();res.end(JSON.stringify(value));};if(options.upstreamDelayMs)setTimeout(finish,options.upstreamDelayMs);else finish();};
    if(url.pathname==='/Items'){
      if(options.embyDown){res.statusCode=503;return send({});}
      const rows=(url.searchParams.has('Ids')?owned.filter(item=>item.Id===url.searchParams.get('Ids')):owned).map(item=>{const row={...item};if(options.requireMetadataFields)for(const field of ['ProductionYear','PremiereDate','CommunityRating'])if(!String(url.searchParams.get('Fields')).split(',').includes(field))delete row[field];return row;});
      return send({Items:rows,TotalRecordCount:rows.length});
    }
    if(url.pathname==='/Items/actor-1/Images/Primary'){res.setHeader('content-type',options.imageType||'image/jpeg');return res.end(options.imageBody||Buffer.from([0xff,0xd8,0xff,0xd9]));}
    if(url.pathname==='/Shows/series-1/Seasons')return send({Items:[{Id:'season-0',IndexNumber:0,Name:'Specials',ChildCount:1},{Id:'season-1',IndexNumber:1,Name:'Season One',ChildCount:2}],TotalRecordCount:2});
    if(url.pathname==='/Shows/series-1/Episodes'){
      const all=options.episodes||episodes,start=Number(url.searchParams.get('StartIndex'))||0;return send({Items:all.slice(start,start+250),TotalRecordCount:all.length});
    }
    if(options.arrDown){res.statusCode=503;return send({message:'SECRET /private/config'});}
    if(url.pathname==='/api/v3/movie')return send(arrMovies);
    if(url.pathname==='/api/v3/series')return send(arrSeries);
    if(/^\/api\/v3\/(movie|series)\/\d+$/.test(url.pathname))return send([...arrMovies,...arrSeries].find(item=>String(item.id)===url.pathname.split('/').at(-1))||{});
    if(url.pathname.endsWith('/lookup'))return send(options.lookup||[]);
    if(url.pathname==='/api/v3/episode')return send(options.arrEpisodes||[]);
    if(url.pathname==='/api/v3/episodefile')return send(options.arrFiles||[]);
    return send({records:[]});
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const upstreamUrl=`http://127.0.0.1:${upstream.address().port}`,socket=http.createServer();
  await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const password='fixture-password-123',salt=crypto.randomBytes(16).toString('hex'),hash=crypto.scryptSync(password,salt,64).toString('hex');
  fs.writeFileSync(path.join(root,'users.json'),JSON.stringify([{id:'a',username:'user-a',role:'user',salt,hash,preferences:{}},{id:'owner',username:'owner',role:'owner',salt,hash,preferences:{}}]));
  fs.writeFileSync(path.join(root,'requests.json'),JSON.stringify(options.requests||[]));
  const preload=path.join(root,'fixture.cjs');
  const tmdbCalls=path.join(root,'tmdb-calls.jsonl');
  fs.writeFileSync(preload,`const fs=require('node:fs'),Module=require('node:module'),original=Module._load;Module._load=function(name,...args){if(name==='./lib/tmdb-discovery')return {createTmdbDiscovery:()=>({configured:()=>${Boolean(options.tmdb)},details:async options=>{fs.appendFileSync(${JSON.stringify(tmdbCalls)},JSON.stringify(options)+'\\n');return ${JSON.stringify(options.tmdb||{})};}})};return original.call(this,name,...args);};`);
  const child=spawn(process.execPath,['--require',preload,path.join(__dirname,'..','server.js')],{stdio:'ignore',env:{...process.env,PORT:String(port),PROVISIONARR_LISTEN_HOST:'127.0.0.1',PROVISIONARR_CONFIG_ROOT:root,PROVISIONARR_REQUEST_LOG:path.join(root,'requests.json'),PROVISIONARR_USERS_FILE:path.join(root,'users.json'),PROVISIONARR_SETTINGS_FILE:path.join(root,'settings.json'),PROVISIONARR_ADMIN_FILE:path.join(root,'admin.json'),PROVISIONARR_SESSION_FILE:path.join(root,'sessions.json'),PROVISIONARR_AUDIT_FILE:path.join(root,'audit.jsonl'),PROVISIONARR_TMDB_TOKEN_FILE:'',PROVISIONARR_EMBY_URL:upstreamUrl,PROVISIONARR_EMBY_API_KEY:'fixture-key',RADARR_URL:upstreamUrl,SONARR_URL:upstreamUrl}});
  t.after(async()=>{if(child.exitCode===null)child.kill();await new Promise(resolve=>child.exitCode===null?child.once('exit',resolve):resolve());await new Promise(resolve=>upstream.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${port}`;
  let ready=false;for(let attempt=0;attempt<100;attempt++){try{if((await fetch(`${base}/api/bootstrap`)).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,20));}assert.equal(ready,true);
  async function login(username='user-a'){const response=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password})});assert.equal(response.status,200);return response.headers.get('set-cookie').split(';')[0];}
  const cookie=await login();
  return {base,calls,login,tmdbCalls:()=>fs.existsSync(tmdbCalls)?fs.readFileSync(tmdbCalls,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[],get:async(url,useCookie=cookie)=>fetch(`${base}${url}`,{headers:{cookie:useCookie}})};
}

test('Emby cast images use the authenticated person image proxy and explicit metadata fields',async t=>{
  const f=await fixture(t,{requireMetadataFields:true,owned:[{...movie,ProductionYear:2009,PremiereDate:'2009-10-10T00:00:00Z',CommunityRating:5.9,People:[{Id:'actor-1',Type:'Actor',Name:'Emby Actor',Role:'Emby role',PrimaryImageTag:'image-tag'}]}],tmdb:{kind:'movie',tmdbId:101,cast:[{name:'Emby Actor',profile:'https://image.tmdb.org/t/p/w185/unused.jpg'}]}});
  const result=await(await f.get('/api/titles/movie/emby/movie-1')).json();
  assert.equal(result.item.year,2009);assert.equal(result.item.releaseDate,'2009-10-10T00:00:00Z');assert.equal(result.item.rating,5.9);
  assert.deepEqual(result.item.cast,[{name:'Emby Actor',character:'Emby role',profile:'/api/images/emby/actor-1'}]);assert.deepEqual(f.tmdbCalls(),[]);
  assert.equal((await fetch(`${f.base}${result.item.cast[0].profile}`)).status,401);
  const image=await f.get(result.item.cast[0].profile);assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/jpeg');assert.equal((await image.arrayBuffer()).byteLength,4);
  assert.doesNotMatch(JSON.stringify(result),/image-tag|fixture-key|UserData/);
});

test('Emby image proxy rejects HTML and serves raster data with a safe derived type',async t=>{
  const bad=await fixture(t,{imageType:'image/jpeg',imageBody:Buffer.from('<script>alert(1)</script>')});
  const rejected=await bad.get('/api/images/emby/actor-1');assert.equal(rejected.status,502);assert.doesNotMatch(await rejected.text(),/<script>/);
  const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  const good=await fixture(t,{imageType:'text/html',imageBody:png});
  const image=await good.get('/api/images/emby/actor-1');assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/png');assert.equal(image.headers.get('x-content-type-options'),'nosniff');assert.match(image.headers.get('content-security-policy'),/sandbox/);assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
  for(const [body,type] of [[Buffer.from('GIF89a'),'image/gif'],[Buffer.from('RIFF0000WEBP'),'image/webp'],[Buffer.from('<svg onload="alert(1)"></svg>'),null]]){
    const sample=await fixture(t,{imageBody:body});const response=await sample.get('/api/images/emby/actor-1');
    assert.equal(response.status,type?200:502);if(type)assert.equal(response.headers.get('content-type'),type);
  }
});

test('missing cast pictures use only exact title IDs and unique full-name matches without changing Emby credits',async t=>{
  const f=await fixture(t,{owned:[{...movie,People:[{Id:'actor-1',Type:'Actor',Name:'Native Actor',Role:'Original lead',PrimaryImageTag:'tag'},{Type:'Actor',Name:' Second  Actor ',Role:'Emby second'},{Type:'Actor',Name:'Duplicate Actor',Role:'Emby third'},{Type:'Actor',Name:'Similar Actor',Role:'Emby fourth'}]}],tmdb:{kind:'movie',tmdbId:101,cast:[{name:'Second Actor',character:'Different role',profile:'https://image.tmdb.org/t/p/w185/second.jpg'},{name:'Duplicate Actor',profile:'https://image.tmdb.org/t/p/w185/a.jpg'},{name:'Duplicate Actor',profile:'https://image.tmdb.org/t/p/w185/b.jpg'},{name:'Similar Actor Jr.',profile:'https://image.tmdb.org/t/p/w185/c.jpg'}],attribution:{tmdb:'TMDB attribution'}}});
  const result=await(await f.get('/api/titles/movie/emby/movie-1')).json();assert.deepEqual(result.item.cast.map(person=>person.character),['Original lead','Emby second','Emby third','Emby fourth']);
  assert.deepEqual(result.item.cast.map(person=>person.profile),['/api/images/emby/actor-1','https://image.tmdb.org/t/p/w185/second.jpg',null,null]);assert.equal(result.item.cast[1].name,' Second  Actor ');assert.equal(result.attribution.tmdb,'TMDB attribution');assert.ok(result.sources.includes('tmdb'));assert.deepEqual(f.tmdbCalls(),[{type:'movie',source:'tmdb',id:'101'}]);
});

test('cast fallback rejects a different title and does not search by name when provider IDs are absent',async t=>{
  const wrong=await fixture(t,{tmdb:{kind:'movie',tmdbId:999,cast:[{name:'Actor',profile:'https://image.tmdb.org/t/p/w185/wrong.jpg'}]}});
  const result=await(await wrong.get('/api/titles/movie/emby/movie-1')).json();assert.equal(result.item.cast[0].profile,null);assert.equal(result.attribution,undefined);
  const missing=await fixture(t,{owned:[{...movie,ProviderIds:{}}],tmdb:{kind:'movie',tmdbId:101,cast:[{name:'Actor',profile:'https://image.tmdb.org/t/p/w185/wrong.jpg'}]}});
  assert.equal((await(await missing.get('/api/titles/movie/emby/movie-1')).json()).item.cast[0].profile,null);assert.deepEqual(missing.tmdbCalls(),[]);
});

test('owned Emby movie details survive direct links without ARR or TMDB and keep filesystem data owner-only',async t=>{
  const f=await fixture(t,{arrDown:true});
  assert.equal((await fetch(`${f.base}/api/titles/movie/emby/movie-1`)).status,401);
  const result=await (await f.get('/api/titles/movie/emby/movie-1')).json();
  assert.equal(result.item.title,'Owned movie');assert.equal(result.item.overview,'Emby overview');assert.equal(result.item.runtimeMinutes,120);assert.equal(result.item.detailPath,'#/title/movie/emby/movie-1');assert.equal(result.availability.status,'available');assert.equal(result.item.mediaRef,null);
  assert.deepEqual(result.item.cast,[{name:'Actor',character:'Character',profile:null}]);
  assert.equal(Object.hasOwn(result,'storage'),false);assert.doesNotMatch(JSON.stringify(result),/private|SECRET|Played|UserData/);
  const owner=await (await f.get('/api/titles/movie/emby/movie-1',await f.login('owner'))).json();
  assert.equal(owner.storage[0].path,'/private/media/movie.mkv');assert.equal(owner.storage[0].sizeBytes,123456);assert.equal(owner.storage[0].videoCodec,'hevc');assert.equal(owner.storage[0].resolution,'1920 × 1080');assert.doesNotMatch(JSON.stringify(owner),/DirectStreamUrl|SECRET/);
  assert.ok(f.calls.every(call=>call.method==='GET'));assert.ok(f.calls.filter(call=>call.url.startsWith('/Items')).every(call=>call.url.includes('EnableUserData=false')));
  const library=await (await f.get('/api/library?type=movie')).json();assert.ok(JSON.stringify(library).includes('#/title/movie/emby/movie-1'));
});

test('Emby series supplies seasons and episodes, real files and private request history',async t=>{
  const f=await fixture(t,{arrSeries:[{id:9,title:'Owned show',tvdbId:202,seasons:[{seasonNumber:0},{seasonNumber:1}]}],requests:[{id:'own',requestedBy:'a',service:'TV',arrId:9,status:'waiting',requestedSeason:0},{id:'other',requestedBy:'other-user',requestedByName:'Private name',service:'TV',arrId:9,status:'waiting'}]});
  const result=await (await f.get('/api/titles/series/emby/series-1')).json();
  assert.equal(result.availability.status,'partial');assert.equal(result.seasons[1].episodeCount,2);assert.equal(result.seasons[1].availableEpisodeCount,1);assert.equal(result.seasons[1].episodes[0].title,'First');assert.equal(result.seasons[1].episodes[1].availability.status,'missing');
  assert.equal(result.seasons[0].seasonNumber,0);assert.ok(result.seasons[0].mediaRef);assert.equal(result.seasons[0].requestable,true);assert.deepEqual(result.requests.map(row=>row.id),['own']);assert.equal(result.requests[0].seasonNumber,0);assert.doesNotMatch(JSON.stringify(result),/Private name|other-user|private\/media|Played/);
  assert.ok(result.seasons.every(season=>season.episodes.every(episode=>!Object.hasOwn(episode,'mediaRef'))));
  const owner=await (await f.get('/api/titles/series/emby/series-1',await f.login('owner'))).json();assert.equal(owner.storage[0].episodeNumber,1);assert.equal(owner.storage[0].sizeBytes,9876);
});

test('episode listings paginate and preserve totals',async t=>{
  const items=Array.from({length:251},(_,index)=>({Id:`episode-${index}`,ParentIndexNumber:1,IndexNumber:index+1,Name:`Episode ${index+1}`,LocationType:'FileSystem'}));
  const f=await fixture(t,{episodes:items});const result=await (await f.get('/api/titles/series/emby/series-1')).json();
  assert.equal(result.seasons[1].episodes.length,251);assert.equal(result.seasons[1].availableEpisodeCount,251);assert.ok(f.calls.some(call=>call.url.includes('/Episodes?')&&call.url.includes('StartIndex=250')));
});

test('TMDB direct links resolve exact owned provider IDs and reject same-title ARR remakes',async t=>{
  const f=await fixture(t,{tmdb:{kind:'movie',serviceId:'radarr',tmdbId:101,title:'Catalog wording',overview:'Catalog overview',attribution:{tmdb:'TMDB attribution'}},arrMovies:[{id:22,tmdbId:999,title:'Owned movie',path:'/wrong/remake'}],lookup:[{id:88,tmdbId:999,title:'Owned movie'}]});
  const result=await (await f.get('/api/titles/movie/tmdb/101')).json();assert.equal(result.item.title,'Owned movie');assert.equal(result.item.overview,'Emby overview');assert.equal(result.item.detailPath,'#/title/movie/emby/movie-1');assert.equal(result.item.mediaRef,null);assert.equal(result.attribution.tmdb,'TMDB attribution');assert.ok(!f.calls.some(call=>call.url==='/api/v3/movie/22'));
});

test('unresolved TV identifiers and Emby outages cannot mint request references',async t=>{
  const f=await fixture(t,{embyDown:true,tmdb:{kind:'series',serviceId:'sonarr',tmdbId:501,title:'Unresolved TV',seasons:[{seasonNumber:1,episodeCount:8}]},lookup:[{tvdbId:999,title:'Unresolved TV'}]});
  const result=await (await f.get('/api/titles/series/tmdb/501')).json();assert.equal(result.availability.status,'unknown');assert.equal(result.item.mediaRef,null);assert.equal(result.seasons[0].mediaRef,null);assert.equal(result.status,'partial');assert.ok(!f.calls.some(call=>call.url.includes('/lookup')));
});

test('wrong media types, nonexistent items and invalid locators do not fabricate details',async t=>{
  const f=await fixture(t);assert.equal((await f.get('/api/titles/series/emby/movie-1')).status,404);assert.equal((await f.get('/api/titles/movie/emby/no-item')).status,404);assert.equal((await f.get('/api/titles/movie/tmdb/0')).status,400);assert.equal((await f.get('/api/titles/movie/tvdb/5')).status,400);
});

test('verified new title issues fresh request references on every direct load',async t=>{
  const f=await fixture(t,{tmdb:{kind:'movie',serviceId:'radarr',tmdbId:505,title:'New movie'},lookup:[{tmdbId:505,title:'New movie',year:2025}]});
  const a=await (await f.get('/api/titles/movie/tmdb/505')).json(),b=await (await f.get('/api/titles/movie/tmdb/505')).json();assert.equal(a.item.requestable,true);assert.ok(a.item.mediaRef);assert.notEqual(a.item.mediaRef,b.item.mediaRef);assert.equal(a.item.detailPath,'#/title/movie/tmdb/505');
});

test('cold title pages overlap ARR and Emby inventory reads without caching request eligibility',async t=>{
  const f=await fixture(t,{upstreamDelayMs:100,owned:[],tmdb:{kind:'movie',serviceId:'radarr',tmdbId:505,title:'New movie'},lookup:[{tmdbId:505,title:'New movie'}]});
  const result=await(await f.get('/api/titles/movie/tmdb/505')).json();
  assert.equal(result.item.requestable,true);
  const inventory=f.calls.find(call=>call.url==='/api/v3/movie'),library=f.calls.find(call=>call.url.startsWith('/Items?'));
  assert.ok(inventory.startedAt<library.finishedAt&&library.startedAt<inventory.finishedAt,'independent slow inventory reads must overlap');
  const again=await(await f.get('/api/titles/movie/tmdb/505')).json();
  assert.notEqual(result.item.mediaRef,again.item.mediaRef);
  assert.equal(f.calls.filter(call=>call.url==='/api/v3/movie').length,2);
  assert.equal(f.calls.filter(call=>call.url.startsWith('/api/v3/movie/lookup')).length,2);
});

test('series pages fetch episodes, owner files and Emby children concurrently without exposing storage to users',async t=>{
  const f=await fixture(t,{upstreamDelayMs:100,arrSeries:[{id:9,title:'Owned show',tvdbId:202,seasons:[{seasonNumber:1}]}]});
  const owner=await f.login('owner');
  const result=await(await f.get('/api/titles/series/emby/series-1',owner)).json();
  assert.equal(result.availability.status,'partial');
  const reads=f.calls.filter(call=>call.url.startsWith('/api/v3/episode')||call.url.startsWith('/Shows/'));
  assert.equal(reads.length,4);
  assert.ok(Math.max(...reads.map(call=>call.startedAt))<Math.min(...reads.map(call=>call.finishedAt)),'all four detail reads must overlap');
  const start=f.calls.length,user=await(await f.get('/api/titles/series/emby/series-1')).json();
  assert.equal(Object.hasOwn(user,'storage'),false);
  assert.equal(f.calls.slice(start).some(call=>call.url.startsWith('/api/v3/episodefile')),false);
});

test('collection choices require verified membership without fetching another collection endpoint',async t=>{
  const f=await fixture(t,{owned:[],arrMovies:[
    {id:1,tmdbId:501,title:'Standalone',collection:null},
    {id:2,tmdbId:502,title:'Unknown membership'},
    {id:3,tmdbId:503,title:'Invalid membership',collection:{tmdbId:0}},
    {id:4,tmdbId:504,title:'Collection member',collection:{tmdbId:900,title:'Fixture collection',private:'SECRET'}}
  ]});
  for(const id of [1,2,3]){const result=await(await f.get(`/api/titles/movie/arr/${id}`)).json();assert.equal(result.item.collectionRef,null);assert.equal(result.item.collection,null);assert.ok(result.item.mediaRef,'movie-only requests remain available');}
  const result=await(await f.get('/api/titles/movie/arr/4')).json();assert.ok(result.item.collectionRef);assert.deepEqual(result.item.collection,{id:900,name:'Fixture collection'});
  assert.equal(f.calls.some(call=>call.url.startsWith('/api/v3/collection')),false);assert.deepEqual(f.tmdbCalls(),[]);assert.doesNotMatch(JSON.stringify(result),/SECRET/);
});

test('TMDB membership survives Emby metadata and an explicit no-collection result hides stale ARR membership',async t=>{
  const metadata={kind:'movie',serviceId:'radarr',tmdbId:101,title:'Catalog title',attribution:{tmdb:'TMDB'},collection:{id:900,name:'Catalog collection'}};
  const f=await fixture(t,{tmdb:metadata});
  const result=await(await f.get('/api/titles/movie/tmdb/101')).json();assert.equal(result.item.mediaRef,null);assert.ok(result.item.collectionRef);assert.deepEqual(result.item.collection,metadata.collection);assert.equal(f.tmdbCalls().length,1);
  const absent=await fixture(t,{tmdb:{...metadata,collection:null},arrMovies:[{id:1,tmdbId:101,title:'Stale collection member',collection:{tmdbId:901,title:'Stale'}}]});
  const hidden=await(await absent.get('/api/titles/movie/tmdb/101')).json();assert.equal(hidden.item.collectionRef,null);assert.equal(hidden.item.collection,null);
});

test('collection metadata does not borrow from ambiguous exact lookup results',async t=>{
  const metadata={kind:'movie',serviceId:'radarr',tmdbId:505,title:'New movie'},raw={tmdbId:505,title:'New movie',collection:{tmdbId:900,title:'Fixture collection'}};
  const known=await fixture(t,{owned:[],tmdb:metadata,lookup:[raw]});
  const available=await(await known.get('/api/titles/movie/tmdb/505')).json();assert.ok(available.item.collectionRef);assert.deepEqual(available.item.collection,{id:900,name:'Fixture collection'});
  const ambiguous=await fixture(t,{owned:[],tmdb:metadata,lookup:[raw,{...raw,collection:{tmdbId:901,title:'Conflicting collection'}}]});
  const hidden=await(await ambiguous.get('/api/titles/movie/tmdb/505')).json();assert.equal(hidden.item.collectionRef,null);assert.equal(hidden.item.collection,null);
  assert.ok([...known.calls,...ambiguous.calls].every(call=>!call.url.startsWith('/api/v3/collection')));
});
