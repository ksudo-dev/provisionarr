const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function frontend(respond = () => ({})) {
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector,{innerHTML:'',textContent:'',attributes:{},getAttribute(name){return this.attributes[name]??null;},setAttribute(name,value){this.attributes[name]=value;},focus(){},showModal(){},close(){},classList:{toggle(){},add(){},remove(){}},value:'',dataset:{}});
    return elements.get(selector);
  };
  const requests = [], calls = [];
  const context = vm.createContext({URLSearchParams,Date,Set,Map,JSON,Number,String,Boolean,Array,Math,console,clearTimeout,setTimeout:()=>0,
    FormData:class { *[Symbol.iterator](){ yield ['username','fixture']; yield ['password','fixture-password']; } },
    document:{querySelector:element,querySelectorAll:()=>[]},location:{hash:'#/home'},window:{matchMedia:()=>({matches:true})},
    fetch:async (url,options) => {requests.push(url);calls.push({url,options});return {ok:true,json:async()=>respond(url,options),headers:{get:()=>null}};}
  });
  const source = fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
  vm.runInContext(source.slice(0,source.indexOf("\n$('#account').onclick")),context);
  return {context,element,requests,calls,run:code=>vm.runInContext(code,context)};
}
const item = {title:'Fixture title',mediaType:'movie',detailPath:'#/title/movie/tmdb/42',overview:'Fixture synopsis',year:2026,genres:['Drama'],mediaRef:'fixture-ref',requestable:true};

test('A requestable standalone movie does not offer a collection request',()=>{
  const app = frontend();
  app.context.data = {item:{...item,tmdbId:42,collection:null,collectionRef:null}};
  const markup = app.run("titlePageContent(data,'movie','#/home')");
  assert.match(markup,/id="request-now"/);
  assert.doesNotMatch(markup,/id="request-collection"/);
});

test('Movie and collection actions remain distinct when the selected movie is already available',()=>{
  const app = frontend();
  app.context.data = {item:{...item,tmdbId:42,collectionRef:'collection-source'}};
  let markup = app.run("titlePageContent(data,'movie','#/home')");
  assert.match(markup,/id="request-now"[^>]*>This movie only</);
  assert.match(markup,/id="request-collection"[^>]*>Missing movies in collection</);
  app.context.data.item = {...app.context.data.item,requestable:false,mediaRef:null,requestUnavailableReason:'Already available'};
  markup = app.run("titlePageContent(data,'movie','#/home')");
  assert.doesNotMatch(markup,/id="request-now"/);
  assert.match(markup,/id="request-collection"/);
  delete app.context.data.item.tmdbId;
  assert.doesNotMatch(app.run("titlePageContent(data,'movie','#/home')"),/id="request-collection"/);
});

test('Collection preview preserves server scope, lists skipped titles, and submits only after confirmation',async()=>{
  const preview = {mediaRef:'resolved-collection-ref',previewId:'preview-id',cost:2,collectionName:'<Collection>',items:[
    {tmdbId:1,title:'<First>',year:2020,status:'requestable'},
    {tmdbId:2,title:'Second',status:'available'},
    {tmdbId:3,title:'Third',status:'downloading'},
    {tmdbId:4,title:'Fourth',status:'unreleased'},
    {tmdbId:5,title:'Fifth',status:'excluded'},
    {tmdbId:6,title:'Sixth',status:'requested'}]};
  const app = frontend(url=>url==='/api/requests/preview'?preview:{message:'Requested'});
  app.run('bootstrap.authenticated = true');
  await app.run("prepareMediaProposal('source-ref',{title:'First'},'collection')");
  assert.equal(app.calls.length,1);
  assert.deepEqual(JSON.parse(app.calls[0].options.body),{mediaRef:'source-ref',scope:'collection'});
  const markup = app.element('#confirm-body').innerHTML;
  assert.match(markup,/2 download items/);
  assert.match(markup,/&lt;Collection&gt;/);
  assert.match(markup,/&lt;First&gt;/);
  assert.doesNotMatch(markup,/<Collection>|<First>/);
  for (const status of ['Already available','Already downloading','Unreleased — skipped','Excluded by administrator','Already requested']) assert.ok(markup.includes(status));
  assert.match(markup,/Future releases are excluded/);
  await app.element('#confirm-action').onclick();
  assert.deepEqual(JSON.parse(app.calls[1].options.body),{mediaRef:'resolved-collection-ref',previewId:'preview-id'});
});

test('Owned movie collection action uses its separate collection reference',async()=>{
  const app = frontend(url=>url.startsWith('/api/titles/')?{item:{...item,tmdbId:42,mediaRef:null,collectionRef:'owned-collection-ref',requestable:false}}:{cost:0,items:[]});
  app.run('bootstrap.authenticated = true');
  await app.run("renderTitle('movie','tmdb','42')");
  await app.element('#request-collection').onclick();
  assert.deepEqual(JSON.parse(app.calls[1].options.body),{mediaRef:'owned-collection-ref',scope:'collection'});
});

test('Empty previews cannot submit and ordinary movie previews do not expand to collections',async()=>{
  const app = frontend(()=>({previewId:'empty-preview',cost:0,items:[]}));
  app.run('bootstrap.authenticated = true');
  await app.run("prepareMediaProposal('single-ref',{title:'Single movie'})");
  assert.deepEqual(JSON.parse(app.calls[0].options.body),{mediaRef:'single-ref'});
  assert.match(app.element('#confirm-body').innerHTML,/id="confirm-action" disabled/);
  assert.match(app.element('#confirm-body').innerHTML,/There are no missing items/);
  await app.element('#confirm-action').onclick();
  assert.equal(app.calls.length,1);
});

test('Every supported detail identity opens a durable title route with safe browse context',()=>{
  const app = frontend();
  for (const source of ['tmdb','tvdb','emby','arr']) {
    app.context.location.hash = '#/library?type=movie&sort=rating&page=2';
    app.context.item = {...item,detailPath:`#/title/movie/${source}/42`};
    app.run('openDetails(item)');
    assert.equal(app.context.location.hash,`#/title/movie/${source}/42?from=%23%2Flibrary%3Ftype%3Dmovie%26sort%3Drating%26page%3D2`);
  }
  assert.equal(app.run("safeBrowseHash('https://example.invalid')"),'#/home');
  assert.equal(app.run("safeReturnHash('#/title/movie/tmdb/42?from=%23%2Fhome')"),'#/title/movie/tmdb/42?from=%23%2Fhome');
  assert.equal(app.run("safeReturnHash('javascript:alert(1)')"),'');
  assert.equal(app.run("titlePath({detailPath:'https://example.invalid'})"),'');
});

test('Disk locations and file metadata are omitted for ordinary users even if supplied',()=>{
  const app = frontend();
  app.context.data = {item,availability:{status:'available'},storage:[{path:'/private-fixture/movie.mkv',sizeBytes:1073741824,quality:'Fixture quality',source:'Emby'}]};
  let markup = app.run("titlePageContent(data,'movie','#/library')");
  assert.doesNotMatch(markup,/private-fixture|Files and storage|Fixture quality/);
  app.run('bootstrap.ownerAuthenticated = true');
  markup = app.run("titlePageContent(data,'movie','#/library')");
  assert.match(markup,/private-fixture\/movie.mkv/);
  assert.match(markup,/1 GiB/);
  assert.match(markup,/Fixture quality/);
  assert.match(markup,/ADMINISTRATOR ONLY/);
});

test('Title details escape metadata, show partial state, and only offer supported season requests',()=>{
  const app = frontend();
  app.context.data = {status:'partial',item:{...item,title:'<script>title</script>',requestable:false,requestUnavailableReason:'TVDB lookup unavailable.'},availability:{status:'partial',label:'Some episodes available'},seasons:[{seasonNumber:1,name:'Season 1',episodeCount:2,availableEpisodeCount:1,requestable:true,mediaRef:'season-ref',episodes:[{episodeNumber:1,title:'<img src=x onerror=alert(1)>',airDate:'2026-01-01',availability:{status:'available'}}]},{seasonNumber:2,requestable:false,requestUnavailableReason:'Season unavailable',episodes:[]}]};
  const markup = app.run("titlePageContent(data,'series','#/home')");
  assert.match(markup,/Some details could not be loaded/);
  assert.match(markup,/TVDB lookup unavailable/);
  assert.match(markup,/data-season-request="0"/);
  assert.doesNotMatch(markup,/data-season-request="1"|request-now|<script>|<img src=x|data-episode-request/);
  assert.match(markup,/&lt;script&gt;title/);
  assert.match(markup,/2 episodes · 1 available/);
});

test('A direct title URL survives authentication and returns to that title',async()=>{
  const app = frontend(url=>url==='/api/bootstrap'?{authenticated:true,adminConfigured:true,user:{role:'user',displayName:'Fixture'}}:{});
  const title = '#/title/series/emby/abc123?from=%23%2Flibrary%3Ftype%3Dseries';
  app.context.location.hash = title;
  app.run('bootstrap.adminConfigured = true');
  await app.run('route()');
  assert.equal(new URLSearchParams(app.context.location.hash.split('?')[1]).get('returnTo'),title);
  await app.element('#login-form').onsubmit({preventDefault(){}});
  assert.equal(app.context.location.hash,title);
});

test('Standalone page fetches by stable identity and ignores responses after navigation',async()=>{
  let resolve;
  const app = frontend(()=>new Promise(done=>{resolve=done;}));
  const rendering = app.run("renderTitle('movie','tmdb','42')");
  await new Promise(done=>setImmediate(done));
  assert.equal(app.requests[0],'/api/titles/movie/tmdb/42');
  app.run('routeGeneration += 1');
  app.element('#page').innerHTML = 'Another page';
  resolve({item});
  await rendering;
  assert.equal(app.element('#page').innerHTML,'Another page');
});

test('Request summaries prefer display status and preserve Specials',()=>{
  const app = frontend();
  app.context.data = {item,requests:[{status:'failed',displayStatus:'available',requestedSeason:0}]};
  const markup = app.run("titlePageContent(data,'series','#/home')");
  assert.match(markup,/Ready to watch<\/strong> · Specials/);
  assert.doesNotMatch(markup,/Needs attention|Season 0/);
});

test('TMDB attribution remains visible with Emby primary data and avoids unrelated provider claims',()=>{
  const app = frontend();
  app.context.data = {item,source:'emby',attribution:{tmdb:'TMDB attribution'},sources:['emby','tmdb']};
  const markup = app.run("titlePageContent(data,'movie','#/library')");
  assert.match(markup,/src="\/brand\/tmdb.svg"/);
  assert.match(markup,/not endorsed or certified by TMDB/);
  assert.doesNotMatch(markup,/Provider filters show|JustWatch/);
  app.context.data = {item,source:'emby',sources:['emby']};
  assert.doesNotMatch(app.run("titlePageContent(data,'movie','#/library')"),/tmdb.svg/);
  assert.match(app.run('tmdbAttribution(true)'),/JustWatch/);
});

test('Large file inventories are grouped into collapsed seasons with accessible paths',()=>{
  const app = frontend();
  app.run('bootstrap.ownerAuthenticated = true');
  app.context.files = Array.from({length:139},(_,index)=>({seasonNumber:index < 2 ? 0 : index < 70 ? 1 : 2,episodeNumber:index + 1,path:`/fixture/episode-${index}.mkv`,sizeBytes:1024}));
  const markup = app.run('titleStorage(files)');
  assert.equal((markup.match(/<details /g) || []).length,3);
  assert.equal((markup.match(/<code>/g) || []).length,139);
  assert.doesNotMatch(markup,/<details[^>]*\sopen(?:\s|>)/);
  assert.match(markup,/<strong>Specials<\/strong><small>2 files/);
  assert.match(markup,/<strong>Season 2<\/strong><small>69 files/);
  assert.match(markup,/<code>\/fixture\/episode-138.mkv<\/code>/);
});
