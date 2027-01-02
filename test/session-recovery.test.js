const test = require('node:test');
const assert = require('node:assert/strict');
const loadFrontend = require('./fixtures/frontend');
const vm = require('node:vm');

function frontend(status = 401, hash = '#/requests') {
  const elements = new Map(), navigations = [], requests=[];
  let reloads = 0, sends = 0;
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {textContent:'',innerHTML:'',classList:{toggle(){},add(){},remove(){}},attributes:{},getAttribute(name){return this.attributes[name]??null;},setAttribute(name,value){this.attributes[name]=value;},addEventListener(){},dataset:{}});
    return elements.get(selector);
  };
  const location = {hash,reload(){reloads++;}};
  const context = vm.createContext({URLSearchParams,Map,Set,console,setTimeout:()=>0,clearTimeout,
    document:{querySelector:element,querySelectorAll:()=>[]},location,
    history:{replaceState(_state,_title,hash){navigations.push(hash);location.hash=hash;}},
    fetch:async target=>{requests.push(target);sends++;if(status==='network')throw new TypeError('Network unavailable');return {status,ok:status===200,json:async()=>({error:'Fixture failure'}),headers:{get:()=>null}};}
  });
  loadFrontend(context);
  const run = code => vm.runInContext(code,context);
  run("bootstrap={authenticated:true,ownerAuthenticated:true,adminConfigured:true,user:{role:'owner'},csrf:'fixture'}");
  return {run,element,location,navigations,requests,get reloads(){return reloads;},get sends(){return sends;}};
}

test('ordinary and owner sign-ins open Discover unless resuming a safe internal link',async()=>{
  for(const owner of [true, false]){
    for(const [returnTo, expected] of [['', '#/home'], ['#/admin', '#/home'], ['https://example.com', '#/home'], ['#/requests', '#/requests']]){
      const app=frontend(200,'#/account?'+new URLSearchParams({returnTo}));
      app.run('loadBootstrap=async()=>{}; loadHealth=async()=>{}; bootstrap.ownerAuthenticated='+owner);
      await app.run('finishLogin()');
      assert.equal(app.location.hash,expected);
      assert.equal(app.sends,0);
    }
  }
});

test('signing out from Account renders the sign-in form even without a hash change',async()=>{
  const app=frontend(200,'#/account');
  app.run('loadBootstrap=async()=>{}');
  await app.run('logout()');
  assert.equal(app.location.hash,'#/account');
  assert.match(app.element('#page').innerHTML,/id="login-form"/);
  assert.equal(app.run('bootstrap.user'),null);
});

test('search defaults to both media types and keeps optional type filtering',async()=>{
  const app=frontend(200);
  await app.run("renderSearch('New Girl')");
  assert.equal(new URL(app.requests[0],'http://fixture').searchParams.get('type'),'all');
  await app.run("renderSearch('New Girl',new URLSearchParams('type=series'))");
  assert.equal(new URL(app.requests[1],'http://fixture').searchParams.get('type'),'series');
});

test('expired requests redirect once, clear auth and preserve internal destination without replay',async()=>{
  const app=frontend();
  await Promise.all([assert.rejects(app.run("api('/api/requests',{method:'POST',body:'{}'})")),assert.rejects(app.run("api('/api/notifications')"))]);
  assert.equal(app.reloads,1);assert.equal(app.navigations.length,1);assert.equal(app.sends,2);
  assert.equal(new URLSearchParams(app.location.hash.split('?')[1]).get('returnTo'),'#/requests');
  assert.equal(app.run('bootstrap.authenticated'),false);assert.equal(app.run('bootstrap.csrf'),null);assert.equal(app.run('bootstrap.user'),null);
  assert.match(app.element('#page').textContent,/Redirecting/);
});

test('login rejection, forbidden response and transport failure never redirect',async()=>{
  for(const [status,url] of [[401,'/api/auth/login'],[403,'/api/admin/settings'],['network','/api/requests'],[500,'/api/health']]){
    const app=frontend(status);await assert.rejects(app.run(`api(${JSON.stringify(url)})`));assert.equal(app.reloads,0);assert.equal(app.run('bootstrap.authenticated'),true);
  }
});

test('safe return accepts protected routes and rejects outside or recursive login destinations',()=>{
  const app=frontend();
  for(const hash of ['#/requests','#/settings?section=users','#/library?page=3','#/title/movie/emby/12','#/discover/series/trending?region=US'])assert.equal(app.run(`safeReturnHash(${JSON.stringify(hash)})`),hash);
  for(const hash of ['https://example.com','#//example.com','#/account?returnTo=%23%2Faccount','javascript:alert(1)','#/unknown'])assert.equal(app.run(`safeReturnHash(${JSON.stringify(hash)})`),'');
});

test('anonymous direct settings links route to sign in and retain the section',async()=>{
  const app=frontend(200,'#/settings?section=users');app.run('bootstrap.authenticated=false;bootstrap.ownerAuthenticated=false');
  await app.run('route()');
  assert.match(app.location.hash,/^#\/account\?/);assert.equal(new URLSearchParams(app.location.hash.split('?')[1]).get('returnTo'),'#/settings?section=users');
  assert.match(app.element('#page').innerHTML,/id="login-form"/);
});

test('recovery on account keeps an existing safe return and explains session expiry',async()=>{
  const app=frontend(401,'#/account?returnTo=%23%2Flibrary');await assert.rejects(app.run("api('/api/account')"));
  assert.equal(new URLSearchParams(app.location.hash.split('?')[1]).get('returnTo'),'#/library');
  app.run('renderAccount()');assert.match(app.element('#page').innerHTML,/Your session ended/);
});
