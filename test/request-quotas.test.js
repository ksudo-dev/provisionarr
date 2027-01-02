const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createQuotaStore, policyFor, quotaLimit} = require('../lib/request-quotas');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'provisionarr-quotas-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let now=Date.parse('2026-12-05T12:00:00Z'), sequence=0;
  const store=createQuotaStore({file:path.join(root,'quotas.json'),now:()=>now,id:()=>`id-${++sequence}`});
  return {store,setNow:value=>{now=Date.parse(value)},advance:milliseconds=>{now+=milliseconds},file:path.join(root,'quotas.json')};
}
const settings={userActiveRequestLimit:5,userRequestLimitHourly:2,userRequestLimit12Hours:3,userRequestLimit24Hours:4};
const user={id:'user',role:'user'};

test('a pruned request stops suppressing new work without losing charges or operation replay', t => {
  const {store} = fixture(t);
  const policy = policyFor(user, settings);
  const reserve = (operationId, activeRequestIds) => store.reserve({
    operationId, activeRequestIds, policy, userId:user.id, cost:1, identities:['movie:101']
  });
  const original = reserve('first', []).admission;
  store.transition(original.id, 'accepted', {requestId:'old'});
  assert.equal(reserve('second', ['old']).duplicate, true);
  assert.equal(reserve('first', []).admission.id, original.id);
  const second = reserve('second', []).admission;
  assert.notEqual(second.id, original.id);
  assert.equal(reserve('third', []).admission.id, second.id);
  assert.equal(store.summary(user.id, policy).windows.hourly.used, 2);
});

test('a completed request can be requested again without erasing its rolling charge',t=>{
  const f=fixture(t),policy=policyFor(user,settings);
  const first=f.store.reserve({operationId:'original',userId:user.id,policy,cost:1,identities:['movie:101']}).admission;
  f.store.transition(first.id,'accepted',{requestId:'completed-request'});
  const repeat=f.store.reserve({operationId:'repeat',userId:user.id,policy,cost:1,identities:['movie:101'],retiredRequestIds:['completed-request']});
  assert.equal(repeat.idempotent,undefined);assert.notEqual(repeat.admission.id,first.id);
  assert.equal(f.store.summary(user.id,policy).windows.hourly.used,2);
  assert.equal(f.store.admissionById(first.id).state,'accepted');
});

test('limits preserve disabled null and blocking zero',()=>{assert.equal(quotaLimit(null),null);assert.equal(quotaLimit(0),0);assert.throws(()=>quotaLimit(-1),/whole numbers/);});
test('policy inherits globals and explicit user overrides without affecting owner exemption',()=>{
  const inherited=policyFor(user,settings);assert.equal(inherited.active.limit,5);assert.equal(inherited.windows.hourly.limit,2);
  const overridden=policyFor({...user,quotaPolicy:{hourly:0,twentyFourHours:null}},settings);assert.equal(overridden.windows.hourly.limit,0);assert.equal(overridden.windows.twentyFourHours.limit,null);assert.equal(overridden.windows.twelveHours.source,'global');
  const owner=policyFor({id:'owner',role:'owner'},settings);assert.equal(owner.ownerExempt,true);assert.equal(owner.active.limit,null);assert.equal(owner.windows.hourly.limit,null);
});
test('accepted work expires independently at each rolling boundary',t=>{
  const f=fixture(t), policy=policyFor(user,settings), admission=f.store.reserve({operationId:'rolling',userId:'user',policy,cost:1,identities:['movie']}).admission;
  f.store.transition(admission.id,'accepted',{acceptedAt:'2026-12-05T12:00:00.000Z'});
  f.advance(60*60*1000+1);let usage=f.store.summary('user',policy,0);assert.equal(usage.windows.hourly.used,0);assert.equal(usage.windows.twelveHours.used,1);
  f.advance(11*60*60*1000);usage=f.store.summary('user',policy,0);assert.equal(usage.windows.twelveHours.used,0);assert.equal(usage.windows.twentyFourHours.used,1);
});
test('grant units cover multiple named windows once and are not multiplied',t=>{
  const f=fixture(t), policy=policyFor(user,{...settings,userRequestLimitHourly:0,userRequestLimit12Hours:null,userRequestLimit24Hours:0});
  const allowance=f.store.requestAllowance({userId:'user',requestedItems:3,reason:'three items',windows:['hourly','twentyFourHours']}).request;
  const decision=f.store.decideAllowance({requestId:allowance.id,ownerId:'owner',revision:1,decision:'approve',approvedItems:3,windows:['hourly','twentyFourHours'],expiresAt:'2026-12-06T12:00:00Z',signature:'decision-1'});
  assert.equal(decision.grant.remainingItems,3);
  const first=f.store.reserve({operationId:'one',userId:'user',policy,cost:2,identities:['a','b']});assert.equal(first.ok,true);assert.equal(first.admission.grantUnits,2);
  const second=f.store.reserve({operationId:'two',userId:'user',policy,cost:1,identities:['c']});assert.equal(second.ok,true);assert.equal(second.admission.grantUnits,1);
  const third=f.store.reserve({operationId:'three',userId:'user',policy,cost:1,identities:['d']});assert.equal(third.ok,false);
  assert.equal(f.store.load().grants[0].remainingItems,0);
});
test('an uncovered violated window still blocks a scoped grant',t=>{
  const f=fixture(t), policy=policyFor(user,{...settings,userRequestLimitHourly:0,userRequestLimit12Hours:null,userRequestLimit24Hours:0});
  const request=f.store.requestAllowance({userId:'user',requestedItems:1,reason:'hour only',windows:['hourly']}).request;
  f.store.decideAllowance({requestId:request.id,ownerId:'owner',revision:1,decision:'approve',approvedItems:1,windows:['hourly'],expiresAt:'2026-12-06T12:00:00Z',signature:'hour'});
  const result=f.store.reserve({operationId:'blocked',userId:'user',policy,cost:1,identities:['movie']});assert.equal(result.ok,false);assert.deepEqual(result.quote.blockedWindows,['hourly','twentyFourHours']);
});
test('released pre-acceptance work restores consumed grant while accepted work does not',t=>{
  const f=fixture(t), policy=policyFor(user,{...settings,userRequestLimitHourly:0,userRequestLimit12Hours:null,userRequestLimit24Hours:null});
  const request=f.store.requestAllowance({userId:'user',requestedItems:1,reason:'one',windows:['hourly']}).request;
  f.store.decideAllowance({requestId:request.id,ownerId:'owner',revision:1,decision:'approve',approvedItems:1,windows:['hourly'],expiresAt:'2026-12-06T12:00:00Z',signature:'grant'});
  const reservation=f.store.reserve({operationId:'release',userId:'user',policy,cost:1,identities:['x']}).admission;f.store.transition(reservation.id,'released');assert.equal(f.store.load().grants[0].remainingItems,1);
  const accepted=f.store.reserve({operationId:'accept',userId:'user',policy,cost:1,identities:['y']}).admission;f.store.transition(accepted.id,'accepted');assert.equal(f.store.load().grants[0].remainingItems,0);assert.equal(f.store.transition(accepted.id,'released').state,'released');assert.equal(f.store.load().grants[0].remainingItems,0);
});
test('unresolved reservations remain charged after nominal windows age out',t=>{
  const f=fixture(t), policy=policyFor(user,{...settings,userRequestLimitHourly:1,userRequestLimit12Hours:1,userRequestLimit24Hours:1});
  assert.equal(f.store.reserve({operationId:'old',userId:'user',policy,cost:1,identities:['x']}).ok,true);f.advance(48*60*60*1000);
  const blocked=f.store.reserve({operationId:'new',userId:'user',policy,cost:1,identities:['y']});assert.equal(blocked.ok,false);assert.deepEqual(blocked.quote.blockedWindows,['hourly','twelveHours','twentyFourHours']);
});
test('operation IDs and allowance decisions are idempotent',t=>{
  const f=fixture(t), policy=policyFor(user,settings);
  const first=f.store.reserve({operationId:'same',userId:'user',policy,cost:1,identities:['movie']});const replay=f.store.reserve({operationId:'same',userId:'user',policy,cost:1,identities:['movie']});assert.equal(replay.idempotent,true);assert.equal(replay.admission.id,first.admission.id);assert.equal(f.store.admissionsFor('user').length,1);
  const request=f.store.requestAllowance({userId:'user',requestedItems:2,reason:'test',windows:['hourly']}).request;
  const input={requestId:request.id,ownerId:'owner',revision:1,decision:'approve',approvedItems:1,windows:['hourly'],expiresAt:'2026-12-06T12:00:00Z',signature:'same-decision'};
  const decided=f.store.decideAllowance(input), repeated=f.store.decideAllowance(input);assert.equal(decided.request.state,'partially_approved');assert.equal(repeated.idempotent,true);assert.equal(f.store.load().grants.length,1);
});
test('missing ledger starts clean while unreadable, corrupt, and invalid ledgers fail closed',t=>{
  const f=fixture(t), policy=policyFor(user,settings);
  assert.equal(f.store.summary('user',policy).windows.hourly.used,0);
  fs.writeFileSync(f.file,'{"version":1');
  assert.throws(()=>f.store.summary('user',policy),error=>error.code==='QUOTA_STATE_INVALID');
  fs.writeFileSync(f.file,JSON.stringify({version:2,trackingStartedAt:'2026-12-05T12:00:00.000Z',admissions:[],grants:[],allowanceRequests:[]}));
  assert.throws(()=>f.store.load(),error=>error.code==='QUOTA_STATE_INVALID');
  fs.rmSync(f.file);fs.mkdirSync(f.file);
  assert.throws(()=>f.store.load(),error=>error.code==='QUOTA_STATE_INVALID');
});
test('a previously loaded quota ledger cannot silently reset if the file disappears',t=>{
  const f=fixture(t),policy=policyFor(user,settings);
  f.store.reserve({operationId:'existing',userId:'user',policy,cost:1,identities:['movie:1']});
  const original=fs.readFileSync(f.file);fs.unlinkSync(f.file);
  assert.throws(()=>f.store.summary('user',policy),error=>error.code==='QUOTA_STATE_INVALID');
  assert.equal(fs.existsSync(f.file),false);
  fs.writeFileSync(f.file,original);
  assert.equal(f.store.summary('user',policy).windows.hourly.used,1);
});
test('a dangling quota-ledger link is not treated as a fresh install',t=>{
  const f=fixture(t);fs.symlinkSync(path.join(path.dirname(f.file),'missing-target'),f.file);
  assert.throws(()=>f.store.load(),error=>error.code==='QUOTA_STATE_INVALID');
  assert.equal(fs.lstatSync(f.file).isSymbolicLink(),true);
});
test('identity deduplication never exposes another users admission',t=>{
  const f=fixture(t), policy=policyFor(user,settings);
  const first=f.store.reserve({operationId:'user-a',userId:'a',policy,cost:1,identities:['movie:7'],requestId:'private-a'});f.store.transition(first.admission.id,'accepted');
  const second=f.store.reserve({operationId:'user-b',userId:'b',policy,cost:1,identities:['movie:7'],requestId:'private-b'});
  assert.equal(second.duplicate,undefined);assert.equal(second.admission.userId,'b');assert.equal(second.admission.requestId,'private-b');assert.notEqual(second.admission.id,first.admission.id);
});
