const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function frontend(respond = () => ({})) {
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector,{innerHTML:'',textContent:'',disabled:false,hidden:false,setAttribute(){},showModal(){},value:'',dataset:{}});
    return elements.get(selector);
  };
  const requests = [];
  const context = vm.createContext({URLSearchParams,Date,Set,Map,JSON,Number,String,Boolean,Array,Math,console,clearTimeout,setTimeout,
    document:{querySelector:element,querySelectorAll:()=>[]},location:{hash:'#/home'},window:{matchMedia:()=>({matches:true})},
    fetch:async url => {requests.push(url); return {ok:true,json:async()=>respond(url),headers:{get:()=>null}};}
  });
  const source = fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
  vm.runInContext(source.slice(0,source.indexOf("\n$('#account').onclick")),context);
  return {context,element,requests,run:code=>vm.runInContext(code,context)};
}

const item = {title:'Fixture title',mediaType:'movie',backdrop:'https://example.invalid/backdrop.jpg',year:2026,rating:8.1,overview:'Fixture overview'};

test('Discover feature uses actual catalog artwork and escapes title markup',()=>{
  const app = frontend();
  app.context.catalog = {rails:{trending:[{...item,title:'<script>fixture</script>'}]}};
  const markup = app.run("discoverFeature(catalog,'movie')");
  assert.match(markup,/https:\/\/example.invalid\/backdrop.jpg/);
  assert.match(markup,/&lt;script&gt;fixture&lt;\/script&gt;/);
  assert.doesNotMatch(markup,/<script>/);
  assert.match(markup,/More details/);
  assert.equal(app.run("discoverFeature({rails:{trending:[]}},'movie')"),'');
});

test('Discover shelves keep media types separate and omit absent personal recommendations',()=>{
  const app = frontend();
  app.context.catalog = {rails:{trending:[item,{title:'TV fixture',mediaType:'series'}],popular:[item]}};
  const markup = app.run("discoverContent(catalog,'movie',{configured:true})");
  assert.match(markup,/Trending this week/);
  assert.doesNotMatch(markup,/TV fixture|Inspired by your library/);
  assert.match(markup,/aria-controls="shelf-trending"/);
  assert.match(markup,/tabindex="0"/);
});

test('Missing request identifiers are described honestly and cannot start requests',()=>{
  const app = frontend();
  app.context.item = {...item,requestable:false,mediaRef:'ignored',requestUnavailableReason:'A TVDB identifier is not available.'};
  const markup = app.run("titlePageContent({item,availability:{status:'unknown'}},'series','#/home')");
  assert.match(markup,/A TVDB identifier is not available/);
  assert.doesNotMatch(markup,/already in the media plan|id="request-now"/);
});

test('Normal navigation uses cache and explicit refresh requests fresh data while preserving filters',async()=>{
  const app = frontend(url => url.startsWith('/api/discover/options') ? {configured:true,source:'TMDB',regions:[{id:'US',name:'United States'}],providers:[{id:8,name:'Netflix'}],genres:[{id:28,name:'Action'}]} : {libraryChecked:true,movies:{status:'ready',source:'TMDB',fetchedAt:'2026-01-02T03:04:05Z',attribution:'Fixture attribution',rails:{trending:[item]}}});
  await app.run("renderHome(new URLSearchParams('type=movie&region=US&provider=8&genre=28&upcoming=1'))");
  assert.equal(app.requests.length,2);
  assert.equal(app.requests[1],'/api/discover?type=movie&region=US&provider=8&genre=28&upcoming=1');
  assert.match(app.element('#discover-library-status').textContent,/is hidden/);
  assert.match(app.element('#discover-freshness').innerHTML,/2026-01-02T03:04:05.000Z/);
  await app.element('#discover-refresh').onclick();
  assert.match(app.requests[2],/&refresh=1$/);
  await app.run('renderHome()');
  assert.equal(app.requests[4],app.requests[1]);
  assert.equal(app.element('#discover-refresh').disabled,false);
});

test('Unconfigured discovery communicates unavailable provider filters and unverified library filtering',async()=>{
  const app = frontend(url=>url.startsWith('/api/discover/options')?{configured:false}:{movies:{status:'empty',rails:{}}});
  await app.run('renderHome()');
  assert.match(app.element('#discover-provider').innerHTML,/Services unavailable/);
  assert.match(app.element('#discover-provider-status').textContent,/not configured/);
  assert.match(app.element('#discover-library-status').textContent,/could not be verified/);
  assert.match(app.element('#discover-freshness').innerHTML || app.element('#discover-freshness').textContent,/Update time unavailable/);
});

test('Trakt shelves appear only for available data with clear source labels and attribution',async()=>{
  const app=frontend(url=>url.startsWith('/api/discover/options')?{configured:true,source:'tmdb',regions:[{id:'US',name:'United States'}],providers:[],genres:[]}:{libraryChecked:true,movies:{status:'partial',source:'tmdb',attribution:{trakt:'Fixture attribution'},errors:{traktWatched:'Temporarily unavailable'},rails:{traktTrending:[item],traktWatched:[],trending:[]}}});
  await app.run('renderHome()');
  const markup=app.element('#discover-catalog').innerHTML;
  assert.match(markup,/Trending on Trakt · Last 24 hours/);
  assert.doesNotMatch(markup,/Most watched on Trakt/);
  assert.match(markup,/Some shelves could not be refreshed/);
  assert.match(app.element('#discover-attribution').innerHTML,/https:\/\/trakt.tv/);
  assert.match(app.element('#discover-attribution').innerHTML,/not endorsed or certified by Trakt/);
  const absent=app.run("discoverContent({status:'ready',rails:{trending:[]}},'movie',{configured:true})");
  assert.doesNotMatch(absent,/Trakt/);
});
