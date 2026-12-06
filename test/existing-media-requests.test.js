const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const test = require('node:test');

function movie(tmdbId, fields = {}) {
  return {id:tmdbId + 1000,tmdbId,title:`Fixture movie ${tmdbId}`,year:2020,
    hasFile:false,monitored:false,isAvailable:true,path:`/fixture/movies/${tmdbId}`,
    qualityProfileId:7,tags:[9],minimumAvailability:'released',collection:{tmdbId:900},...fields};
}

async function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-existing-media-'));
  const password = 'fixture-password-123',salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password,salt,64).toString('hex');
  fs.writeFileSync(path.join(root,'users.json'),JSON.stringify(['owner','user','other'].map(id=>({id,username:id,role:id==='owner'?'owner':'user',salt,hash,preferences:{}}))));
  fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({pauseRequestsWhenStorageLow:false,userAutoApprove:true,...options.settings}));
  const state = {movies:structuredClone(options.movies || [movie(101)]),queue:structuredClone(options.queue || []),
    members:structuredClone(options.members || [{tmdbId:101,title:'Fixture movie 101',year:2020,releaseDate:'2020-01-01'}]),writes:[],commands:[]};
  const upstream = http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    const url = new URL(req.url,'http://fixture');
    const chunks = [];for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (data,status=200) => {res.statusCode=status;res.end(JSON.stringify(data));};
    if(req.method !== 'GET') state.writes.push({method:req.method,path:url.pathname,body});
    if(url.pathname === '/api/v3/movie/lookup') {
      const id = Number(url.searchParams.get('term')?.replace('tmdb:',''));
      return send([state.movies.find(row=>row.tmdbId===id) || movie(id)]);
    }
    if(url.pathname === '/api/v3/collection') return send([{id:10,tmdbId:900,title:'Fixture collection',monitored:false,movies:state.members}]);
    if(url.pathname === '/api/v3/movie') {
      if(req.method === 'GET') return send(state.movies);
      const added = {...body,id:state.movies.length+2000,hasFile:false,isAvailable:true};
      state.movies.push(added);return send(added,201);
    }
    if(/^\/api\/v3\/movie\/\d+$/.test(url.pathname)) {
      const index = state.movies.findIndex(row=>row.id===Number(url.pathname.split('/').at(-1)));
      if(index < 0) return send({},404);
      if(req.method === 'PUT') state.movies[index] = body;
      return send(state.movies[index]);
    }
    if(url.pathname === '/api/v3/command') {
      if(options.commandFailure) return send({message:'Fixture command rejected'},503);
      const command = {id:state.writes.length,name:body.name,status:'queued',body};
      state.commands.push(command);return send(command,201);
    }
    if(/^\/api\/v3\/command\/\d+$/.test(url.pathname)) return send(state.commands.find(row=>row.id===Number(url.pathname.split('/').at(-1))) || {},state.commands.length?200:404);
    if(url.pathname === '/api/v3/queue') return send({records:state.queue,totalRecords:state.queue.length});
    if(url.pathname === '/api/v3/rootfolder') return send([{id:1,path:'/fixture/movies'}]);
    if(url.pathname === '/api/v3/qualityprofile') return send([{id:1,name:'Default'}]);
    if(url.pathname === '/api/v3/series') return send([]);
    return send({records:[],totalRecords:0});
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
  const socket = http.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
  const port = socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath,[path.join(__dirname,'..','server.js')],{stdio:'ignore',env:{...process.env,
    PORT:String(port),PROVISIONARR_LISTEN_HOST:'127.0.0.1',PROVISIONARR_CONFIG_ROOT:root,
    PROVISIONARR_REQUEST_LOG:path.join(root,'requests.json'),PROVISIONARR_USERS_FILE:path.join(root,'users.json'),
    PROVISIONARR_SETTINGS_FILE:path.join(root,'settings.json'),PROVISIONARR_ADMIN_FILE:path.join(root,'admin.json'),
    PROVISIONARR_SESSION_FILE:path.join(root,'sessions.json'),PROVISIONARR_QUOTA_FILE:path.join(root,'quotas.json'),
    PROVISIONARR_AUDIT_FILE:path.join(root,'audit.jsonl'),PROVISIONARR_EMBY_URL:'',PROVISIONARR_EMBY_API_KEY:'',
    PROVISIONARR_TMDB_TOKEN_FILE:'',PROVISIONARR_TRAKT_CLIENT_ID_FILE:'',PROVISIONARR_ADMIN_WEBHOOK_FILE:'',
    RADARR_URL:upstreamUrl,SONARR_URL:upstreamUrl}});
  t.after(async()=>{
    if(child.exitCode===null) child.kill();
    await new Promise(resolve=>child.exitCode===null?child.once('exit',resolve):resolve());
    await new Promise(resolve=>upstream.close(resolve));
    fs.rmSync(root,{recursive:true,force:true});
  });
  let ready = false;
  for(let attempt=0;attempt<100;attempt++) {
    try {if((await fetch(`${base}/api/bootstrap`)).ok){ready=true;break;}} catch {}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.equal(ready,true,'isolated fixture server starts');
  async function login(username='owner') {
    const response = await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password})});
    assert.equal(response.status,200);
    const data = await response.json();
    return {cookie:response.headers.get('set-cookie').split(';')[0],'x-csrf-token':data.csrf,'content-type':'application/json'};
  }
  const owner = await login();
  async function call(url,body,headers=owner) {
    const response = await fetch(`${base}${url}`,{method:body===undefined?'GET':'POST',headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  const records = () => fs.existsSync(path.join(root,'requests.json'))?JSON.parse(fs.readFileSync(path.join(root,'requests.json'))):[];
  const ledger = () => JSON.parse(fs.readFileSync(path.join(root,'quotas.json')));
  const writeLedger = value => fs.writeFileSync(path.join(root,'quotas.json'),JSON.stringify(value));
  return {state,call,login,owner,records,ledger,writeLedger};
}

async function title(f,tmdbId=101,headers) {
  const result = await f.call(`/api/titles/movie/arr/${tmdbId+1000}`,undefined,headers);
  assert.equal(result.status,200,JSON.stringify(result.data));
  return result.data.item;
}

async function preview(f,item,scope,headers) {
  const result = await f.call('/api/requests/preview',{mediaRef:scope==='collection'?item.collectionRef || item.mediaRef:item.mediaRef,...(scope?{scope}:{})},headers);
  assert.equal(result.status,200,JSON.stringify(result.data));
  return result.data;
}

function collectionFixture(overrides={}) {
  return {movies:[movie(101),movie(102,{hasFile:true}),movie(103)],queue:[{id:1,movieId:1103,status:'downloading'}],
    members:[101,102,103,104,105,106].map(tmdbId=>({tmdbId,title:`Fixture movie ${tmdbId}`,year:2020,
      releaseDate:tmdbId===105?'2999-01-01':'2020-01-01',isExcluded:tmdbId===106})),...overrides};
}

test('existing unmonitored movies are reused with saved settings and one exact movie search',async t=>{
  const original = movie(101), f = await fixture(t,{movies:[original]});
  const item = await title(f);assert.equal(item.requestable,true);
  const plan = await preview(f,item);assert.equal(plan.cost,1);
  const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId});
  assert.equal(result.status,201,JSON.stringify(result.data));assert.equal(result.data.accepted,true);
  assert.deepEqual(f.state.writes,[{method:'PUT',path:'/api/v3/movie/1101',body:{...original,monitored:true}},
    {method:'POST',path:'/api/v3/command',body:{name:'MoviesSearch',movieIds:[1101]}}]);
  assert.equal(f.records().length,1);assert.equal(f.records()[0].requestedBy,'owner');assert.equal(f.records()[0].arrId,1101);
});

test('monitored movies without a file or active download remain requestable',async t=>{
  const f = await fixture(t,{movies:[movie(101,{monitored:true})]});
  const item = await title(f);assert.equal(item.requestable,true);
  const plan = await preview(f,item);assert.equal(plan.cost,1);
  const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId});
  assert.equal(result.data.accepted,true,JSON.stringify(result.data));
  assert.deepEqual(f.state.writes.filter(row=>row.path==='/api/v3/command').map(row=>row.body),[{name:'MoviesSearch',movieIds:[1101]}]);
});

test('a newly available or queued movie has zero cost and cannot start a duplicate search',async t=>{
  for(const status of ['available','downloading']) await t.test(status,async t=>{
    const f = await fixture(t), item = await title(f);
    if(status==='available') f.state.movies[0].hasFile=true;
    else f.state.queue.push({id:1,movieId:1101,status:'downloading'});
    const plan = await preview(f,item);assert.equal(plan.cost,0);
    const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId});
    assert.equal(result.data.accepted,false,JSON.stringify(result.data));
    assert.deepEqual(f.state.writes,[]);assert.deepEqual(f.records(),[]);
  });
});

test('collection preview excludes owned, queued, future and excluded movies, and replay cannot start another search',async t=>{
  const f = await fixture(t,collectionFixture()), item = await title(f);
  const plan = await preview(f,item,'collection');
  assert.equal(plan.cost,2);
  assert.deepEqual(plan.items.map(row=>[row.tmdbId,row.status]),[[101,'requestable'],[102,'available'],[103,'downloading'],[104,'requestable'],[105,'unreleased'],[106,'excluded']]);
  assert.notEqual(plan.mediaRef,item.collectionRef);
  const body = {mediaRef:plan.mediaRef,previewId:plan.previewId};
  const result = await f.call('/api/requests',body);
  assert.equal(result.status,201,JSON.stringify(result.data));
  assert.equal(result.data.results.filter(row=>row.accepted).length,2);
  const records = f.records();assert.equal(records.length,2);assert.ok(records.every(row=>row.requestedBy==='owner'));
  assert.deepEqual(records.map(row=>row.title).sort(),['Fixture movie 101','Fixture movie 104']);
  assert.deepEqual(f.state.writes.filter(row=>row.path==='/api/v3/movie').map(row=>row.body.tmdbId),[104]);
  assert.deepEqual(f.state.writes.filter(row=>row.path==='/api/v3/command').map(row=>row.body),[{name:'MoviesSearch',movieIds:[1101]}]);
  assert.ok(f.state.writes.every(row=>row.path!=='/api/v3/collection'));
  const before = structuredClone(f.state.writes);
  const replay = await f.call('/api/requests',body);
  assert.equal(replay.status,201,JSON.stringify(replay.data));assert.deepEqual(f.state.writes,before);assert.equal(f.records().length,2);
});

test('changed collection availability rejects stale confirmation before any write',async t=>{
  const f = await fixture(t,collectionFixture()), item = await title(f), plan = await preview(f,item,'collection');
  f.state.movies[0].hasFile=true;
  const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId});
  assert.equal(result.status,409,JSON.stringify(result.data));assert.equal(result.data.code,'REQUEST_SCOPE_CHANGED');
  assert.deepEqual(f.state.writes,[]);assert.deepEqual(f.records(),[]);
});

test('changed collection membership requires a fresh preview before dispatch',async t=>{
  const f = await fixture(t,collectionFixture()), item = await title(f), plan = await preview(f,item,'collection');
  f.state.members.push({tmdbId:107,title:'Fixture movie 107',year:2020,releaseDate:'2020-01-01'});
  const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId});
  assert.equal(result.status,409,JSON.stringify(result.data));assert.equal(result.data.code,'REQUEST_SCOPE_CHANGED');
  assert.deepEqual(f.state.writes,[]);assert.deepEqual(f.records(),[]);
});

test('collection dispatch charges each movie and holds excess user quota without bypassing it',async t=>{
  const f = await fixture(t,collectionFixture({settings:{userActiveRequestLimit:5,userRequestLimitHourly:1,userRequestLimit12Hours:null,userRequestLimit24Hours:null}}));
  const user = await f.login('user'), item = await title(f,101,user), plan = await preview(f,item,'collection',user);
  const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId},user);
  assert.equal(result.status,202,JSON.stringify(result.data));
  assert.equal(result.data.results.filter(row=>row.accepted).length,1);assert.equal(result.data.results.filter(row=>row.pendingApproval).length,1);
  const records = f.records();assert.equal(records.length,2);assert.ok(records.every(row=>row.requestedBy==='user'));
  assert.equal(records.filter(row=>row.status==='pending_approval').length,1);
  assert.equal(f.state.writes.filter(row=>row.path==='/api/v3/movie').length,0);
  const quota = await f.call('/api/quota',undefined,user);assert.equal(quota.data.usage.windows.hourly.used,1);
});

test('collection preview authorization cannot be reused by another user',async t=>{
  const f = await fixture(t,collectionFixture()), item = await title(f), plan = await preview(f,item,'collection');
  const user = await f.login('user');
  const result = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId},user);
  assert.equal(result.status,409,JSON.stringify(result.data));assert.deepEqual(f.state.writes,[]);
});

test('another user cannot replace a collection preview binding by previewing its reference again',async t=>{
  const f = await fixture(t,collectionFixture()), item = await title(f), plan = await preview(f,item,'collection');
  const user = await f.login('user');
  for(const scope of [undefined,'collection']) {
    const result = await f.call('/api/requests/preview',{mediaRef:plan.mediaRef,...(scope?{scope}:{})},user);
    assert.equal(result.status,403,JSON.stringify(result.data));
  }
  assert.deepEqual(f.state.writes,[]);
  const ownerResult = await f.call('/api/requests',{mediaRef:plan.mediaRef,previewId:plan.previewId});
  assert.equal(ownerResult.status,201,JSON.stringify(ownerResult.data));
  assert.equal(ownerResult.data.results.filter(row=>row.accepted).length,2);
});

test('two users requesting a movie during queue lag start one search without sharing private request IDs',async t=>{
  const f = await fixture(t), user = await f.login('user'), other = await f.login('other');
  const firstItem = await title(f,101,user), secondItem = await title(f,101,other);
  const firstPlan = await preview(f,firstItem,undefined,user), secondPlan = await preview(f,secondItem,undefined,other);
  const first = await f.call('/api/requests',{mediaRef:firstPlan.mediaRef,previewId:firstPlan.previewId},user);
  assert.equal(first.data.accepted,true,JSON.stringify(first.data));assert.ok(first.data.requestId);
  assert.deepEqual(f.state.queue,[]);
  const second = await f.call('/api/requests',{mediaRef:secondPlan.mediaRef,previewId:secondPlan.previewId},other);
  assert.equal(f.state.writes.filter(row=>row.path==='/api/v3/command').length,1,JSON.stringify(second.data));
  assert.ok(!JSON.stringify(second.data).includes(first.data.requestId),'response must not disclose the first user request ID');
  const visible = await f.call('/api/requests',undefined,other);
  assert.ok(visible.data.requests.every(row=>row.requestedBy==='other'));
  assert.ok(!JSON.stringify(visible.data).includes(first.data.requestId));
});

test('failed search after monitoring remains uncertain through replay and owner reconciliation',async t=>{
  const f = await fixture(t,{commandFailure:true}), item = await title(f), plan = await preview(f,item);
  const body = {mediaRef:plan.mediaRef,previewId:plan.previewId};
  const first = await f.call('/api/requests',body);
  assert.ok(first.status>=400,JSON.stringify(first.data));assert.equal(f.state.movies[0].monitored,true);
  assert.equal(f.state.writes.filter(row=>row.path==='/api/v3/command').length,1);
  const replay = await f.call('/api/requests',body);
  assert.equal(replay.data.accepted,false,JSON.stringify(replay.data));assert.equal(replay.data.reconciliationRequired,true);
  const held = await f.call('/api/admin/quota/admissions?state=held');assert.equal(held.data.admissions.length,1);
  const result = await f.call(`/api/admin/quota/admissions/${held.data.admissions[0].id}/reconcile`,{});
  assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.state,'uncertain');
  assert.equal(f.state.writes.filter(row=>row.path==='/api/v3/command').length,1);
  const records = f.records();assert.equal(records.length,1);
  assert.equal(records[0].requestedBy,'owner');assert.equal(records[0].status,'failed');
  assert.equal(records[0].reconciliationRequired,true);assert.equal(records[0].failureReason,'search_unconfirmed');
  const history = await f.call('/api/requests');
  assert.equal(history.data.requests.length,1);assert.equal(history.data.requests[0].displayStatus,'failed');
  assert.equal(history.data.requests[0].id,records[0].id);
});

test('a previously completed movie can be requested again without erasing its earlier quota charge',async t=>{
  const f = await fixture(t,{settings:{userRequestLimitHourly:3}}), user = await f.login('user');
  const firstItem = await title(f,101,user), firstPlan = await preview(f,firstItem,undefined,user);
  const first = await f.call('/api/requests',{mediaRef:firstPlan.mediaRef,previewId:firstPlan.previewId},user);
  assert.equal(first.data.accepted,true,JSON.stringify(first.data));
  f.state.movies[0].hasFile=true;
  const completed = await f.call('/api/requests',undefined,user);
  assert.equal(completed.data.requests[0].displayStatus,'available');
  const ledger = f.ledger(), firstAdmissionId = ledger.admissions[0].id;
  ledger.admissions[0].acceptedAt = new Date(Date.now()-10*60*1000).toISOString();f.writeLedger(ledger);
  f.state.movies[0].hasFile=false;
  const secondItem = await title(f,101,user), secondPlan = await preview(f,secondItem,undefined,user);
  assert.equal(secondPlan.cost,1);
  const second = await f.call('/api/requests',{mediaRef:secondPlan.mediaRef,previewId:secondPlan.previewId},user);
  assert.equal(second.data.accepted,true,JSON.stringify(second.data));assert.notEqual(second.data.requestId,first.data.requestId);
  assert.equal(f.state.writes.filter(row=>row.path==='/api/v3/command').length,2);
  assert.equal(f.ledger().admissions.find(row=>row.id===firstAdmissionId).state,'accepted');
  const quota = await f.call('/api/quota',undefined,user);assert.equal(quota.data.usage.windows.hourly.used,2);
});
