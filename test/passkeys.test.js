const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {PasskeyService, resolveWebAuthnConfig} = require('../lib/passkeys');

const b64 = value => Buffer.from(value).toString('base64url');

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-passkeys-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  let now = 1_800_000_000_000;
  let registrations = 0;
  let authentications = 0;
  const calls = [];
  const webauthn = {
    async generateRegistrationOptions(options) {
      calls.push(['registration-options', options]);
      return {challenge:b64(`registration-${++registrations}`), rp:{id:options.rpID}, user:{id:options.userID.toString('base64url')}};
    },
    async verifyRegistrationResponse(options) {
      calls.push(['registration-verify', options]);
      const id = options.response.id;
      return {verified:true, registrationInfo:{userVerified:true, credential:{id, publicKey:Buffer.from(`public-${id}`), counter:0, transports:['internal']}, credentialDeviceType:'multiDevice', credentialBackedUp:true}};
    },
    async generateAuthenticationOptions(options) {
      calls.push(['authentication-options', options]);
      return {challenge:b64(`authentication-${++authentications}`), rpId:options.rpID, allowCredentials:[]};
    },
    async verifyAuthenticationResponse(options) {
      calls.push(['authentication-verify', options]);
      return {verified:true, authenticationInfo:{userVerified:true, newCounter:options.credential.counter + 1, credentialDeviceType:'multiDevice', credentialBackedUp:true}};
    },
    ...overrides
  };
  const config = {enabled:true, origin:'https://provisionarr.example.test', rpId:'provisionarr.example.test', rpName:'Provisionarr Test', challengeTtlMs:300_000};
  const service = new PasskeyService({config, file:path.join(root, 'passkeys.json'), clock:() => now, webauthn});
  return {service, webauthn, calls, root, config, tick:milliseconds => { now += milliseconds; }};
}

async function register(service, user, id, sessionKey = `session-${user.id}`) {
  const start = await service.registrationOptions({user, sessionKey});
  return service.verifyRegistration({challengeId:start.challengeId, user, sessionKey, response:{id, response:{transports:['internal']}}, name:`Passkey ${id}`});
}

test('configuration is opt-in and requires one exact trusted HTTPS origin and matching RP ID', () => {
  assert.deepEqual(resolveWebAuthnConfig({}), {enabled:false});
  assert.throws(() => resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'https://example.test'}), /require both/);
  assert.throws(() => resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'http://example.test', PROVISIONARR_WEBAUTHN_RP_ID:'example.test'}), /require HTTPS/);
  assert.throws(() => resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'https://example.test/path', PROVISIONARR_WEBAUTHN_RP_ID:'example.test'}), /only the scheme/);
  assert.throws(() => resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'https://example.test', PROVISIONARR_WEBAUTHN_RP_ID:'evil.test'}), /must equal/);
  assert.deepEqual(resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'https://login.example.test', PROVISIONARR_WEBAUTHN_RP_ID:'example.test', PROVISIONARR_WEBAUTHN_RP_NAME:'Test RP'}), {enabled:true, origin:'https://login.example.test', rpId:'example.test', rpName:'Test RP', challengeTtlMs:300_000});
  assert.equal(resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'http://127.0.0.1:3010', PROVISIONARR_WEBAUTHN_RP_ID:'127.0.0.1', PROVISIONARR_WEBAUTHN_TEST_ALLOW_HTTP:'true'}, '127.0.0.1').enabled, true);
  assert.throws(() => resolveWebAuthnConfig({PROVISIONARR_WEBAUTHN_ORIGIN:'http://127.0.0.1:3010', PROVISIONARR_WEBAUTHN_RP_ID:'127.0.0.1', PROVISIONARR_WEBAUTHN_TEST_ALLOW_HTTP:'true'}, '0.0.0.0'), /require HTTPS/);
});

test('registration is bound to user and session, consumed once, and persisted without private material', async t => {
  const {service, calls, root} = fixture(t);
  const alice = {id:'alice', username:'alice', displayName:'Alice'};
  const start = await service.registrationOptions({user:alice, sessionKey:'session-a'});
  await assert.rejects(service.verifyRegistration({challengeId:start.challengeId, user:{...alice, id:'mallory'}, sessionKey:'session-a', response:{id:b64('wrong')}, name:'Wrong'}), error => error.code === 'PASSKEY_REGISTRATION_BINDING');
  await assert.rejects(service.verifyRegistration({challengeId:start.challengeId, user:alice, sessionKey:'session-a', response:{id:b64('wrong')}, name:'Wrong'}), error => error.code === 'PASSKEY_REGISTRATION_EXPIRED');

  const saved = await register(service, alice, b64('alice-credential'));
  assert.equal(saved.name, `Passkey ${b64('alice-credential')}`);
  assert.equal(service.list('alice').length, 1);
  const registrationCall = calls.find(([kind]) => kind === 'registration-verify')[1];
  assert.equal(registrationCall.expectedOrigin, 'https://provisionarr.example.test');
  assert.equal(registrationCall.expectedRPID, 'provisionarr.example.test');
  assert.equal(registrationCall.requireUserVerification, true);
  const raw = fs.readFileSync(path.join(root, 'passkeys.json'), 'utf8');
  assert.equal(raw.includes('private'), false);
  assert.equal(raw.includes('session-a'), false);
  assert.equal(fs.statSync(path.join(root, 'passkeys.json')).mode & 0o777, 0o600);
});

test('discoverable authentication verifies user handle, rotates the app session upstream, and rejects replay', async t => {
  const {service, calls} = fixture(t);
  const alice = {id:'alice', username:'alice', displayName:'Alice'};
  const credentialId = b64('alice-credential');
  await register(service, alice, credentialId);
  const start = await service.authenticationOptions();
  const userHandle = service.state.userHandles.alice;
  const result = await service.verifyAuthentication({flowToken:start.flowToken, response:{id:credentialId, response:{userHandle}}, userExists:id => id === 'alice'});
  assert.equal(result.userId, 'alice');
  assert.ok(result.credential.lastUsedAt);
  assert.equal(service.state.credentials[0].counter, 0, 'synced credentials do not rely on a shared signature counter');
  const authenticationCall = calls.find(([kind]) => kind === 'authentication-verify')[1];
  assert.equal(authenticationCall.expectedOrigin, 'https://provisionarr.example.test');
  assert.equal(authenticationCall.expectedRPID, 'provisionarr.example.test');
  assert.equal(authenticationCall.requireUserVerification, true);
  await assert.rejects(service.verifyAuthentication({flowToken:start.flowToken, response:{id:credentialId, response:{userHandle}}, userExists:() => true}), error => error.code === 'PASSKEY_AUTHENTICATION_EXPIRED');

  const tampered = await service.authenticationOptions();
  await assert.rejects(service.verifyAuthentication({flowToken:tampered.flowToken, response:{id:credentialId, response:{userHandle:b64('mallory')}}, userExists:() => true}), error => error.code === 'PASSKEY_AUTHENTICATION_FAILED');
});

test('expired challenges and concurrent reuse are rejected before a second verification', async t => {
  let releaseVerification;
  let verificationStarted;
  const started = new Promise(resolve => { verificationStarted = resolve; });
  const blocked = new Promise(resolve => { releaseVerification = resolve; });
  const {service, tick} = fixture(t, {async verifyAuthenticationResponse(options) { verificationStarted(); await blocked; return {verified:true, authenticationInfo:{userVerified:true, newCounter:options.credential.counter, credentialDeviceType:'multiDevice', credentialBackedUp:true}}; }});
  const alice = {id:'alice', username:'alice', displayName:'Alice'};
  const id = b64('credential');
  await register(service, alice, id);
  const expired = await service.authenticationOptions();
  tick(300_001);
  await assert.rejects(service.verifyAuthentication({flowToken:expired.flowToken, response:{id, response:{userHandle:service.state.userHandles.alice}}, userExists:() => true}), error => error.code === 'PASSKEY_AUTHENTICATION_EXPIRED');

  const fresh = await service.authenticationOptions();
  const input = {flowToken:fresh.flowToken, response:{id, response:{userHandle:service.state.userHandles.alice}}, userExists:() => true};
  const first = service.verifyAuthentication(input);
  await started;
  await assert.rejects(service.verifyAuthentication(input), error => error.code === 'PASSKEY_AUTHENTICATION_EXPIRED');
  releaseVerification();
  assert.equal((await first).userId, 'alice');
});

test('credential management is account-scoped and removing the last passkey preserves password fallback', async t => {
  const {service} = fixture(t);
  const alice = {id:'alice', username:'alice', displayName:'Alice'};
  const bob = {id:'bob', username:'bob', displayName:'Bob'};
  const credential = await register(service, alice, b64('alice-credential'));
  assert.deepEqual(service.list('bob'), []);
  assert.throws(() => service.rename('bob', credential.recordId, 'Stolen'), error => error.code === 'PASSKEY_NOT_FOUND');
  assert.throws(() => service.remove('bob', credential.recordId), error => error.code === 'PASSKEY_NOT_FOUND');
  assert.equal(service.rename('alice', credential.recordId, 'Laptop').name, 'Laptop');
  service.remove('alice', credential.recordId);
  assert.deepEqual(service.list('alice'), []);
  assert.equal(service.state.userHandles.alice !== undefined, true);
  await register(service, bob, b64('bob-credential'));
  service.removeUser('bob');
  assert.deepEqual(service.list('bob'), []);
  assert.equal(service.state.userHandles.bob, undefined);
});

test('passkey changes preserve damaged or externally changed storage and recover after repair', async t => {
  const {service,root}=fixture(t),user={id:'alice',username:'alice'};
  const credential=await register(service,user,b64('alice-credential'));
  const file=path.join(root,'passkeys.json'),original=fs.readFileSync(file,'utf8');
  for(const replacement of ['{"private-marker":',original+'\n']) {
    fs.writeFileSync(file,replacement);
    assert.throws(()=>service.rename('alice',credential.recordId,'Changed'),error=>['PASSKEY_STORAGE_UNAVAILABLE','PASSKEY_STORAGE_CHANGED'].includes(error.code));
    assert.equal(fs.readFileSync(file,'utf8'),replacement);
    assert.equal(service.list('alice')[0].name,credential.name);
  }
  fs.unlinkSync(file);
  assert.throws(()=>service.remove('alice',credential.recordId),error=>error.code==='PASSKEY_STORAGE_CHANGED');
  assert.equal(fs.existsSync(file),false);
  fs.writeFileSync(file,original);
  assert.equal(service.rename('alice',credential.recordId,'Repaired').name,'Repaired');
});
