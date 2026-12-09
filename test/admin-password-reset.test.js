const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

const oldPassword='fixture-old-password',newPassword='fixture-replacement-password';
function passwordRecord(password){const salt=crypto.randomBytes(16).toString('hex');return {salt,hash:crypto.scryptSync(password,salt,64).toString('hex')};}

test('owner reset protects other accounts, revokes all target sessions and persists safely',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'provisionarr-password-reset-'));
  const users=[
    {id:'owner',username:'owner',displayName:'Owner',role:'owner',...passwordRecord(oldPassword),preferences:{}},
    {id:'target',username:'target',displayName:'Target User',role:'user',...passwordRecord(oldPassword),email:'fixture@example.com',embyUserId:'fixture-profile',quotaPolicy:{hourly:3},preferences:{notifications:false,appearance:{theme:'indigo'}}},
    {id:'other',username:'other',displayName:'Other User',role:'user',...passwordRecord(oldPassword),preferences:{}},
    {id:'unexpected-role',username:'otherrole',role:'admin',...passwordRecord(oldPassword)}
  ];
  fs.writeFileSync(path.join(root,'users.json'),JSON.stringify(users));
  const accounts={};
  const sessions=['owner','target','target','other'].map((userId,index)=>{
    const token=crypto.randomBytes(32).toString('hex'),csrf=`fixture-csrf-${index}`;
    accounts[`${userId}${index===2?'2':''}`]={cookie:`arr_session=${token}`,csrf};
    return [crypto.createHash('sha256').update(token).digest('hex'),{csrf,userId,role:users.find(user=>user.id===userId).role,expires:Date.now()+3600000}];
  });
  fs.writeFileSync(path.join(root,'sessions.json'),JSON.stringify(sessions));
  const port=34100+Math.floor(Math.random()*1000),base=`http://127.0.0.1:${port}`;
  const env={...process.env,PORT:String(port),PROVISIONARR_LISTEN_HOST:'127.0.0.1',PROVISIONARR_CONFIG_ROOT:root,PROVISIONARR_REQUEST_LOG:path.join(root,'requests.json'),PROVISIONARR_USERS_FILE:path.join(root,'users.json'),PROVISIONARR_SETTINGS_FILE:path.join(root,'settings.json'),PROVISIONARR_ADMIN_FILE:path.join(root,'admin.json'),PROVISIONARR_AUDIT_FILE:path.join(root,'audit.jsonl')};
  let output='',child;
  const start=async()=>{
    child=spawn(process.execPath,[path.join(__dirname,'../server.js')],{env,stdio:['ignore','pipe','pipe']});
    child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);
    for(let count=0;count<100;count++){try{if((await fetch(`${base}/api/bootstrap`)).ok)return;}catch{}await new Promise(resolve=>setTimeout(resolve,50));}
    throw new Error('Fixture server did not start');
  };
  const stop=()=>new Promise(resolve=>{if(child.exitCode!==null)return resolve();child.once('exit',resolve);child.kill();});
  t.after(async()=>{await stop();fs.rmSync(root,{recursive:true,force:true});});
  await start();
  const reset=(account,body={newPassword},target='target',csrf=account?.csrf)=>fetch(`${base}/api/admin/users/${target}/password`,{method:'PUT',headers:{'content-type':'application/json',...(account?{cookie:account.cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:JSON.stringify(body)});
  const readUsers=()=>JSON.parse(fs.readFileSync(path.join(root,'users.json'),'utf8'));
  assert.equal((await reset(null)).status,401);
  assert.equal((await reset(accounts.target)).status,403);
  assert.equal((await reset(accounts.owner,{newPassword},'target','wrong')).status,403);
  assert.equal((await reset(accounts.owner,{newPassword},'target',null)).status,403);
  for(const body of [null,[],{},'password',{newPassword:123456789012},{newPassword:{}},{newPassword:['long-enough-password']},{newPassword:'short'},{newPassword:'x'.repeat(257)}])assert.equal((await reset(accounts.owner,body)).status,400);
  assert.equal((await reset(accounts.owner,{newPassword},'missing')).status,404);
  assert.equal((await reset(accounts.owner,{newPassword},'owner')).status,400);
  assert.equal((await reset(accounts.owner,{newPassword},'unexpected-role')).status,400);
  assert.deepEqual(readUsers(),users);
  const sessionPath=path.join(root,'sessions.json');
  fs.renameSync(sessionPath,`${sessionPath}.backup`);fs.mkdirSync(sessionPath);
  assert.equal((await reset(accounts.owner)).status,503);
  assert.deepEqual(readUsers(),users);
  fs.rmdirSync(sessionPath);fs.renameSync(`${sessionPath}.backup`,sessionPath);
  const response=await reset(accounts.owner);
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});assert.equal(response.headers.get('set-cookie'),null);
  const changed=readUsers(),target=changed.find(user=>user.id==='target');
  assert.notEqual(target.salt,users[1].salt);assert.notEqual(target.hash,users[1].hash);
  assert.equal(target.hash,crypto.scryptSync(newPassword,target.salt,64).toString('hex'));
  assert.deepEqual({...target,salt:users[1].salt,hash:users[1].hash},users[1]);
  assert.deepEqual(changed.filter(user=>user.id!=='target'),users.filter(user=>user.id!=='target'));
  const savedSessions=JSON.parse(fs.readFileSync(path.join(root,'sessions.json'),'utf8'));
  assert.deepEqual(savedSessions.map(([,session])=>session.userId).sort(),['other','owner']);
  const checkSessions=async()=>{for(const [name,account] of Object.entries(accounts)){const result=await(await fetch(`${base}/api/bootstrap`,{headers:{cookie:account.cookie}})).json();assert.equal(result.authenticated,!name.startsWith('target'));}};
  await checkSessions();await stop();await start();await checkSessions();
  const login=password=>fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'target',password})});
  assert.equal((await login(oldPassword)).status,401);assert.equal((await login(newPassword)).status,200);
  const audit=fs.readFileSync(path.join(root,'audit.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(entry=>entry.action==='user_password_reset');
  assert.equal(audit.length,1);assert.equal(audit[0].userId,'target');assert.equal(audit[0].actorId,'owner');
  assert.deepEqual(Object.keys(audit[0]).sort(),['action','actorId','at','ip','userId']);
  for(const file of fs.readdirSync(root).filter(file=>fs.statSync(path.join(root,file)).isFile())){
    const data=fs.readFileSync(path.join(root,file),'utf8');assert.equal(data.includes(newPassword),false);assert.equal(data.includes(oldPassword),false);
  }
  assert.equal(output.includes(newPassword),false);assert.equal(output.includes(oldPassword),false);
});
