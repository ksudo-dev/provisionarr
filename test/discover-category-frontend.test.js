const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function frontend(respond = () => ({})) {
  const elements = new Map(),collections = new Map(),requests = [],observers = [];
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector,{innerHTML:'',textContent:'',attributes:{},getAttribute(name){return this.attributes[name]??null;},setAttribute(name,value){this.attributes[name]=value;},focus(){},classList:{toggle(){},add(){},remove(){}},dataset:{}});
    return elements.get(selector);
  };
  const context = vm.createContext({URLSearchParams,Date,Set,Map,JSON,Number,String,Boolean,Array,Object,Math,console,clearTimeout,setTimeout:()=>0,
    FormData:class { *[Symbol.iterator](){ yield ['username','fixture']; yield ['password','fixture-password']; } },
    ResizeObserver:class {constructor(callback){this.callback=callback;observers.push(this);}observe(){}disconnect(){this.disconnected=true;}},requestAnimationFrame:callback=>callback(),
    document:{querySelector:element,querySelectorAll:selector=>collections.get(selector)||[]},location:{hash:'#/home'},window:{matchMedia:()=>({matches:true})},
    fetch:async url=>{requests.push(url);return {ok:true,json:async()=>respond(url),headers:{get:()=>null}};}
  });
  const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
  vm.runInContext(source.slice(0,source.indexOf("\n$('#account').onclick")),context);
  return {context,element,collections,requests,observers,run:code=>vm.runInContext(code,context)};
}
const item={title:'Fixture title',mediaType:'movie',detailPath:'#/title/movie/tmdb/1'};

test('Shelf controls use card positions, disable bounds and ignore inner event targets',()=>{
  const app=frontend(),events=new Map();
  const shelf={id:'shelf-trending',scrollWidth:1400,clientWidth:600,scrollLeft:0,getBoundingClientRect:()=>({left:50}),addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)};
  shelf.children=Array.from({length:7},(_,index)=>({getBoundingClientRect:()=>({left:50+index*200-shelf.scrollLeft})}));
  const previous={dataset:{direction:'-1'}},next={dataset:{direction:'1'}};
  app.collections.set('.discover-poster-rail',[shelf]);
  app.collections.set('[aria-controls="shelf-trending"][data-scroll-shelf]',[previous,next]);
  app.run('bindShelfControls()');
  assert.equal(previous.disabled,true);assert.equal(next.disabled,false);
  next.onclick({target:{dataset:{}}});assert.equal(shelf.scrollLeft,600);assert.equal(previous.disabled,false);
  next.onclick();assert.equal(shelf.scrollLeft,800);assert.equal(next.disabled,true);
  previous.onclick();assert.equal(shelf.scrollLeft,200);assert.equal(next.disabled,false);
  shelf.onkeydown({target:shelf,key:'Home',preventDefault(){}});assert.equal(shelf.scrollLeft,0);assert.equal(previous.disabled,true);
  let prevented=0;events.get('wheel')({deltaX:0,deltaY:3,deltaMode:1,preventDefault(){prevented+=1;}});assert.equal(shelf.scrollLeft,72);assert.equal(prevented,1);
  events.get('wheel')({deltaX:0,deltaY:-1,deltaMode:2,preventDefault(){prevented+=1;}});assert.equal(shelf.scrollLeft,0);assert.equal(prevented,2);
  events.get('wheel')({deltaX:20,deltaY:4,deltaMode:0,preventDefault(){prevented+=1;}});assert.equal(shelf.scrollLeft,0);assert.equal(prevented,2);
  events.get('wheel')({deltaX:0,deltaY:-20,deltaMode:0,preventDefault(){prevented+=1;}});assert.equal(shelf.scrollLeft,0);assert.equal(prevented,2);
  shelf.onkeydown({target:shelf,key:'End',preventDefault(){}});assert.equal(shelf.scrollLeft,800);assert.equal(next.disabled,true);
  events.get('wheel')({deltaX:0,deltaY:20,deltaMode:0,preventDefault(){prevented+=1;}});assert.equal(shelf.scrollLeft,800);assert.equal(prevented,2);
  shelf.scrollWidth=600;shelf.scrollLeft=0;app.observers[0].callback();assert.equal(previous.disabled,true);assert.equal(next.disabled,true);
  app.run('shelfCleanup()');assert.equal(events.size,0);assert.equal(app.observers[0].disconnected,true);
});

test('Category heading and end card share a real filtered full-list link',()=>{
  const app=frontend();app.context.items=[item];
  const html=app.run("discoverShelf('trending','Trending this week',items,'movie',new URLSearchParams('region=GB&provider=8&genre=18&upcoming=1'))");
  const links=[...html.matchAll(/href="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(links.length,2);assert.equal(links[0],links[1]);assert.match(links[0],/#\/discover\/movie\/trending\?region=GB&amp;provider=8&amp;genre=18&amp;upcoming=1/);
  assert.match(html,/View all Trending this week titles/);
});

test('Full category page retains filters across API calls, pagination and title return paths',async()=>{
  const app=frontend(()=>({title:'Trending this week',items:[item],status:'ready',page:2,hasMore:true,nextPage:3,source:'tmdb',attribution:{tmdb:'fixture'}}));
  const hash='#/discover/movie/trending?region=GB&provider=8&genre=18&upcoming=1&page=2';app.context.location.hash=hash;
  await app.run("renderDiscoverCategory('movie','trending',new URLSearchParams('region=GB&provider=8&genre=18&upcoming=1&page=2'))");
  assert.equal(app.requests[0],'/api/discover/category?type=movie&category=trending&region=GB&provider=8&genre=18&upcoming=1&page=2');
  assert.match(app.element('#category-pagination').innerHTML,/page=3/);assert.match(app.element('#category-pagination').innerHTML,/Previous page/);
  app.context.item=item;app.run('openDetails(item)');
  assert.equal(new URLSearchParams(app.context.location.hash.split('?')[1]).get('from'),hash);
  assert.equal(app.run(`safeBrowseHash(${JSON.stringify(hash)})`),hash);
});

test('Partial and expired category pages never falsely claim the end of results',async()=>{
  const app=frontend(()=>({items:[],status:'partial',message:'Snapshot expired. Start again.',errors:{category:'expired'},hasMore:false,nextPage:1}));
  await app.run("renderDiscoverCategory('movie','trending',new URLSearchParams('page=3'))");
  const markup=app.element('#category-pagination').innerHTML;
  assert.match(markup,/Restart from page 1/);assert.match(markup,/Retry page/);assert.doesNotMatch(markup,/End of available results/);
  assert.match(app.element('#category-results').innerHTML,/Snapshot expired/);
});

test('Direct category links survive authentication',async()=>{
  const app=frontend(url=>url==='/api/bootstrap'?{authenticated:true,adminConfigured:true,user:{role:'user',displayName:'Fixture'}}:{});
  const hash='#/discover/series/traktWatched?region=US&genre=18&page=2';app.context.location.hash=hash;
  app.run('bootstrap.adminConfigured = true');await app.run('route()');
  assert.equal(new URLSearchParams(app.context.location.hash.split('?')[1]).get('returnTo'),hash);
  await app.element('#login-form').onsubmit({preventDefault(){}});assert.equal(app.context.location.hash,hash);
});

test('Explicit category retry revalidates partial results without changing the canonical URL',async()=>{
  const app=frontend(()=>({items:[item],status:'partial',errors:{trending:'Temporary provider issue'},hasMore:true,nextPage:3}));
  const hash='#/discover/movie/trending?region=GB&provider=8&genre=18&page=2';app.context.location.hash=hash;
  await app.run("renderDiscoverCategory('movie','trending',new URLSearchParams('region=GB&provider=8&genre=18&page=2'))");
  assert.equal(new URL(app.requests[0],'http://fixture.invalid').searchParams.has('retry'),false);
  await app.element('#category-retry').onclick();
  const retried=new URL(app.requests[1],'http://fixture.invalid');
  assert.equal(retried.searchParams.get('retry'),'1');assert.equal(retried.searchParams.get('page'),'2');assert.equal(retried.searchParams.get('provider'),'8');assert.equal(retried.searchParams.get('genre'),'18');
  assert.equal(app.context.location.hash,hash);
  await app.run("renderDiscoverCategory('movie','trending',new URLSearchParams('page=2'))");
  assert.equal(new URL(app.requests[2],'http://fixture.invalid').searchParams.has('retry'),false);
});
