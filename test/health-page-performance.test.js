const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');
const healthSource=source.slice(source.indexOf('async function collectHealth()'),source.indexOf('function auditEntries('));
const services={sonarr:{id:'sonarr',label:'TV',type:'series'},radarr:{id:'radarr',label:'Movies',type:'movie'},prowlarr:{id:'prowlarr',label:'Prowlarr',system:'/api/v1/system/status',health:'/api/v1/health'}};

function harness(api){const context=vm.createContext({api,services,diskStatus:()=>({low:false}),Date});vm.runInContext(healthSource,context);return context;}

test('health starts independent service reads together and shares a pending page refresh',async()=>{
  const calls=[];
  const context=harness((service,endpoint)=>new Promise(resolve=>calls.push({service:service.id,endpoint,resolve})));
  const first=context.health(),second=context.health();
  assert.equal(calls.length,8,'three reads for each ARR service and two Prowlarr reads should start without waiting');
  assert.deepEqual(calls.filter(call=>call.service==='prowlarr').map(call=>call.endpoint),['/api/v1/system/status','/api/v1/health']);
  for(const call of calls)call.resolve({status:200,data:call.endpoint.endsWith('/health')?[{message:`${call.service} health warning`}]:call.endpoint.includes('/queue')?{records:[{id:1,title:'Fixture title',status:'failed'}]}:{version:'fixture'}});
  const [a,b]=await Promise.all([first,second]);
  assert.equal(a,b);
  assert.equal(a.services.length,3);
  assert.equal(a.alerts.length,5);
  assert.equal(a.alerts.filter(alert=>alert.id.startsWith('queue-')).length,2);
  assert.equal(await context.health(),a);
  assert.equal(calls.length,8,'warm page reads reuse the existing short health cache');
});

test('one failed service preserves other health checks and queue alerts',async()=>{
  const context=harness(async(service,endpoint)=>{
    if(service.id==='prowlarr')throw new Error('Fixture offline');
    if(endpoint.endsWith('/system/status'))return {status:service.id==='radarr'?503:200,data:{version:'fixture'}};
    return {status:200,data:endpoint.includes('/queue')?{records:[{id:3,title:'Fixture title',trackedDownloadStatus:'warning'}]}:[]};
  });
  const result=await context.health();
  assert.equal(result.services.find(service=>service.id==='sonarr').ok,true);
  assert.equal(result.services.find(service=>service.id==='radarr').ok,false);
  assert.equal(result.services.find(service=>service.id==='prowlarr').ok,false);
  assert.equal(result.alerts.filter(alert=>alert.id.startsWith('queue-')).length,2);
  assert.ok(result.alerts.some(alert=>alert.id==='prowlarr-down'));
});
