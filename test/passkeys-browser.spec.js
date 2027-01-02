const {test, expect} = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

let root;
let child;
let baseURL;
let applicationEnv;
const password = 'synthetic-passkey-password';
const artifacts = process.env.PROVISIONARR_BROWSER_ARTIFACTS || path.join(os.tmpdir(), 'provisionarr-passkey-artifacts');

function passwordRecord(value) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {salt, hash:crypto.scryptSync(value, salt, 64).toString('hex')};
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error(`Passkey fixture did not start: ${url}`);
}

async function addAuthenticator(client) {
  return (await client.send('WebAuthn.addVirtualAuthenticator', {options:{protocol:'ctap2', ctap2Version:'ctap2_1', transport:'internal', hasResidentKey:true, hasUserVerification:true, isUserVerified:true, automaticPresenceSimulation:true}})).authenticatorId;
}

async function restartApplication() {
  child.kill();
  await new Promise(resolve => child.once('exit', resolve));
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {env:applicationEnv, stdio:'ignore'});
  await waitFor(`${baseURL}/api/bootstrap`);
}

async function screenshot(page, name) {
  fs.mkdirSync(artifacts, {recursive:true});
  await page.screenshot({path:path.join(artifacts, name), fullPage:true});
}

async function passwordLogin(page) {
  await page.goto(`${baseURL}/#/account`);
  await page.getByRole('link', {name:'Click here for Password Login'}).click();
  await page.getByLabel('Username').fill('fixture-user');
  await page.getByLabel('Password').fill(password);
  await page.locator('#login-form').getByRole('button', {name:'Sign in'}).click();
  await expect(page).toHaveURL(/#\/home$/);
  await expect(page.getByRole('dialog',{name:'Set up a passkey'})).toBeVisible();
  await page.getByRole('button',{name:'Not now'}).click();
}

test.beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-passkey-browser-'));
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify([
    {id:'fixture-user', username:'fixture-user', displayName:'Fixture Passkey User', role:'user', ...passwordRecord(password), preferences:{}},
    {id:'fixture-owner', username:'fixture-owner', displayName:'Fixture Owner', role:'owner', ...passwordRecord(password), preferences:{}}
  ]));
  const port = await unusedPort();
  baseURL = `http://localhost:${port}`;
  applicationEnv = {...process.env, PORT:String(port), PROVISIONARR_LISTEN_HOST:'127.0.0.1', PROVISIONARR_CONFIG_ROOT:root, PROVISIONARR_REQUEST_LOG:path.join(root, 'requests.json'), PROVISIONARR_USERS_FILE:path.join(root, 'users.json'), PROVISIONARR_SETTINGS_FILE:path.join(root, 'settings.json'), PROVISIONARR_ADMIN_FILE:path.join(root, 'admin.json'), PROVISIONARR_AUDIT_FILE:path.join(root, 'audit.jsonl'), PROVISIONARR_SESSION_FILE:path.join(root, 'sessions.json'), PROVISIONARR_PASSKEYS_FILE:path.join(root, 'passkeys.json'), PROVISIONARR_WEBAUTHN_ORIGIN:baseURL, PROVISIONARR_WEBAUTHN_RP_ID:'localhost', PROVISIONARR_WEBAUTHN_RP_NAME:'Provisionarr Synthetic Test', PROVISIONARR_WEBAUTHN_TEST_ALLOW_HTTP:'true', PROVISIONARR_SECURE_COOKIES:'false', SONARR_URL:'http://127.0.0.1:65534', RADARR_URL:'http://127.0.0.1:65534'};
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {env:applicationEnv, stdio:'ignore'});
  await waitFor(`${baseURL}/api/bootstrap`);
});

test.afterAll(async () => {
  if (child?.exitCode === null) child.kill();
  if (child?.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
  if (root) fs.rmSync(root, {recursive:true, force:true});
});

test('first sign-in page has only the passkey button and a password login link', async ({page}) => {
  await page.goto(`${baseURL}/#/account`);
  const button=page.getByRole('button',{name:'Use a passkey'});
  await expect(button).toBeVisible();
  expect(await button.getAttribute('class')).toContain('request-button');
  await expect(page.locator('#login-form')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'A new way to sign in'})).toBeVisible();
  await page.getByRole('link',{name:'Click here for Password Login'}).click();
  await expect(page.getByLabel('Password')).toBeVisible();
  await expect(page.getByRole('button',{name:'Use a passkey'})).toBeVisible();
});

test('the first page does not open a passkey prompt without a click', async ({page}) => {
  await page.addInitScript(() => {const original=navigator.credentials.get.bind(navigator.credentials);navigator.credentials.get=(...args)=>{window.passkeyPromptCount=(window.passkeyPromptCount||0)+1;return original(...args)};});
  await page.goto(`${baseURL}/#/account`);
  await page.waitForTimeout(300);
  expect(await page.evaluate(()=>window.passkeyPromptCount||0)).toBe(0);
  await expect(page.getByRole('button',{name:'Use a passkey'})).toBeEnabled();
});

test('password sign-in offers passkey setup and the new passkey works', async ({page,browserName}) => {
  test.skip(browserName!=='chromium','CDP virtual authenticators are Chromium-only.');
  await page.addInitScript(() => {const get=navigator.credentials.get.bind(navigator.credentials),create=navigator.credentials.create.bind(navigator.credentials);navigator.credentials.get=(...args)=>{window.passkeyHadUserActivation=navigator.userActivation.isActive;return get(...args)};navigator.credentials.create=(...args)=>{window.passkeyCreationHadUserActivation=navigator.userActivation.isActive;return create(...args)};});
  const client=await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');await addAuthenticator(client);
  await page.goto(`${baseURL}/#/account`);
  await page.getByRole('link',{name:'Click here for Password Login'}).click();
  await page.getByLabel('Username').fill('fixture-user');await page.getByLabel('Password').fill(password);
  await page.locator('#login-form').getByRole('button',{name:'Sign in'}).click();
  const dialog=page.getByRole('dialog',{name:'Set up a passkey'});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button',{name:'Set up passkey'}).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>window.passkeyCreationHadUserActivation)).toBe(true);
  await page.goto(`${baseURL}/#/account`);
  const state=await (await page.request.get(baseURL+'/api/bootstrap')).json();
  const keys=(await (await page.request.get(baseURL+'/api/passkeys')).json()).passkeys;
  expect(keys).toHaveLength(1);
  await page.locator('.account-actions').getByRole('button',{name:'Sign out'}).click();
  await page.getByRole('button',{name:'Use a passkey'}).click();
  await expect(page).toHaveURL(/#\/home$/);
  expect(await page.evaluate(()=>window.passkeyHadUserActivation)).toBe(true);
  const csrf=(await (await page.request.get(baseURL+'/api/bootstrap')).json()).csrf;
  const deleted=await page.request.delete(`${baseURL}/api/passkeys/${keys[0].recordId}`,{headers:{origin:baseURL,'x-csrf-token':csrf},data:{currentPassword:password}});
  expect(deleted.status()).toBe(200);expect(state.authenticated).toBe(true);
});


test('virtual authenticators cover registration, multiple credentials, rename, removal, passkey login, and password fallback', async ({page, browserName}) => {
  test.skip(browserName !== 'chromium', 'CDP virtual authenticators are Chromium-only.');
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  let authenticator = await addAuthenticator(client);
  await passwordLogin(page);
  await page.goto(`${baseURL}/#/account`);
  await expect(page.getByRole('heading', {name:'Passkeys'})).toBeVisible();
  expect(await page.evaluate(async () => (await fetch('/api/passkeys/register/options', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'})).status)).toBe(403);
  await expect(page.locator('#passkey-add-form input[type=password]')).toHaveCount(0);
  await expect(page.locator('.passkey-row')).toHaveCount(0);
  await page.getByLabel('Passkey name').fill('Fixture phone');
  await page.getByRole('button', {name:'Add passkey'}).click();
  await expect(page.getByText('Fixture phone', {exact:true})).toBeVisible();

  await client.send('WebAuthn.removeVirtualAuthenticator', {authenticatorId:authenticator});
  authenticator = await addAuthenticator(client);
  await page.getByLabel('Passkey name').fill('Fixture security key');
  await page.getByRole('button', {name:'Add passkey'}).click();
  await expect(page.locator('.passkey-row')).toHaveCount(2);
  await screenshot(page, 'passkeys-account-desktop.png');
  await page.setViewportSize({width:390, height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await screenshot(page, 'passkeys-account-mobile.png');
  await page.setViewportSize({width:1280, height:900});

  const first = page.locator('.passkey-row').filter({hasText:'Fixture phone'});
  await first.locator('input[name="name"]').fill('Renamed fixture phone');
  await first.getByRole('button', {name:'Save name'}).click();
  await expect(page.getByText('Renamed fixture phone', {exact:true})).toBeVisible();
  const renamed = page.locator('.passkey-row').filter({hasText:'Renamed fixture phone'});
  await renamed.getByRole('button', {name:'Remove'}).click();
  await renamed.getByLabel('Current password').fill(password);
  await renamed.getByRole('button', {name:'Confirm removal'}).click();
  await expect(page.locator('.passkey-row')).toHaveCount(1);

  await page.locator('.account-actions').getByRole('button', {name:'Sign out'}).click();
  await expect(page.locator('#passkey-login')).toBeVisible();
  await page.goto(`${baseURL}/#/account`);
  await page.getByRole('button', {name:'Use a passkey'}).click();
  await expect(page).toHaveURL(/#\/home$/);
  await expect(page.getByRole('heading', {name:'Discover',exact:true})).toBeVisible();
  expect((await (await page.request.get(baseURL+'/api/bootstrap')).json()).user.displayName).toBe('Fixture Passkey User');
  await restartApplication();
  await page.reload();
  await expect(page.getByRole('heading', {name:'Discover',exact:true})).toBeVisible();
  expect((await (await page.request.get(baseURL+'/api/bootstrap')).json()).user.displayName).toBe('Fixture Passkey User');

  await page.goto(`${baseURL}/#/account`);
  await page.locator('.account-actions').getByRole('button', {name:'Sign out'}).click();
  await expect(page.locator('#passkey-login')).toBeVisible();
  await expect(page.locator('#sign-out')).toBeHidden();
  await passwordLogin(page);
  const state = JSON.parse(fs.readFileSync(path.join(root, 'passkeys.json'), 'utf8'));
  expect(state.credentials).toHaveLength(1);
  expect(JSON.stringify(state)).not.toContain(password);
});

test('corner sign out stays reachable, handles failures and ends the session', async ({page,browserName}) => {
  const button=page.locator('#sign-out');
  await page.goto(baseURL+'/#/account');
  await expect(page.locator('#passkey-login')).toBeVisible();
  await expect(button).toBeHidden();
  await passwordLogin(page);
  await expect(button).toHaveAccessibleName('Sign out');
  for(const [width,height,route] of [[1340,760,'home'],[1024,720,'account'],[390,844,'help'],[320,568,'help']]) {
    await page.setViewportSize({width,height});
    await page.goto(baseURL+'/#/'+route);
    await expect(button).toBeVisible();
    for(const bottom of [false,true]){
      await page.evaluate(end=>scrollTo({top:end?document.documentElement.scrollHeight:0,behavior:'instant'}),bottom);
      const box=await button.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x).toBeLessThan(24);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(height-box.y-box.height).toBeCloseTo(14,0);
      await button.click({trial:true});
    }
  }
  await page.route('**/api/auth/logout',route=>route.abort(),{times:1});
  await button.click();
  await expect(page.locator('#toast')).toContainText('Sign out failed');
  await expect(button).toBeEnabled();
  await page.locator('#mobile-menu').click();
  await expect(page.locator('#primary-nav')).toHaveClass(/open/);
  await button.focus();
  await button.press('Enter');
  await expect(page.locator('#passkey-login')).toBeVisible();
  await expect(button).toBeHidden();
  expect((await (await page.request.get(baseURL+'/api/bootstrap')).json()).authenticated).toBe(false);
  await page.reload();
  await expect(page.locator('#passkey-login')).toBeVisible();
  await expect(button).toBeHidden();
});

test('Users enrolls only the signed-in owner without a password prompt', async ({page,browserName}) => {
  const api=page.request;
  const optionsURL=baseURL+'/api/passkeys/register/options';
  const anonymous=await api.post(optionsURL,{headers:{origin:baseURL},data:{}});
  expect(anonymous.status()).toBe(401);
  const login=await api.post(baseURL+'/api/auth/login',{data:{username:'fixture-owner',password}});
  const {csrf}=await login.json();
  const headers={origin:baseURL,'x-csrf-token':csrf};
  const probe=await api.post(optionsURL,{headers,data:{userId:'fixture-user'}});
  expect((await probe.json()).options.user.name).toBe('fixture-owner');
  await page.setViewportSize({width:1340,height:760});
  await page.goto(baseURL+'/#/settings?section=users');
  const panel=page.locator('#users-settings .passkey-card');
  await expect(page.locator('#sign-out')).toBeVisible();
  await expect(panel).toContainText('fixture-owner');
  await expect(panel.locator('input[type=password]')).toHaveCount(0);
  const add=panel.getByRole('button',{name:'Add passkey'});
  await expect(add).toBeInViewport();
  await expect(add).toBeEnabled();
  fs.mkdirSync(artifacts,{recursive:true});
  await page.screenshot({path:path.join(artifacts,`passkeys-users-${browserName}.png`)});
  await page.setViewportSize({width:390,height:844});
  expect(await panel.evaluate(el=>el.getBoundingClientRect().right<=innerWidth)).toBe(true);
  await page.setViewportSize({width:1340,height:760});
  if(browserName!=='chromium') return;
  const client=await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  await addAuthenticator(client);
  await panel.getByLabel('Passkey name').fill('Test Mac');
  const start=page.waitForRequest(optionsURL);
  await add.click();
  expect((await start).postDataJSON()).toEqual({});
  await expect(panel.locator('.passkey-row')).toHaveCount(1);
  const mine=(await (await api.get(baseURL+'/api/passkeys')).json()).passkeys;
  expect(mine.map(key=>key.name)).toEqual(['Test Mac']);
  const removal=await api.delete(baseURL+'/api/passkeys/'+mine[0].recordId,{headers,data:{}});
  expect(removal.status()).toBe(403);
  await page.goto(baseURL+'/#/account');
  await expect(page.locator('#account-form')).toBeVisible();
  await expect(page.locator('#passkey-add-form')).toHaveCount(0);
  await page.locator('.account-actions').getByRole('button',{name:'Sign out'}).click();
  await expect(page.locator('#passkey-login')).toBeVisible();
  await page.getByRole('button',{name:'Use a passkey'}).click();
  await expect(page).toHaveURL(/#\/home$/);
  await expect(page.getByRole('heading', {name:'Discover',exact:true})).toBeVisible();
  expect((await (await page.request.get(baseURL+'/api/bootstrap')).json()).user.displayName).toBe('Fixture Owner');
});

test('passkey requests reject missing and mismatched origins even with forwarded headers', async ({request}) => {
  for (const origin of ['', 'https://wrong.example.test']) {
    const result = await request.post(`${baseURL}/api/passkeys/authenticate/options`, {
      headers: {...(origin ? {origin} : {}), 'x-forwarded-host':new URL(baseURL).host}, data:{}
    });
    expect(result.status()).toBe(403);
    expect((await result.json()).code).toBe('PASSKEY_ORIGIN_MISMATCH');
    expect(result.headers()['set-cookie']).toBeUndefined();
  }
});

test('cancellation and unsupported browsers explain password fallback without changing credentials', async ({page}) => {
  await page.goto(`${baseURL}/#/account`);
  await page.evaluate(() => { window.SimpleWebAuthnBrowser.startAuthentication = async () => { const error = new Error('cancelled'); error.name = 'NotAllowedError'; throw error; }; });
  await page.getByRole('button', {name:'Use a passkey'}).click();
  await expect(page.locator('#toast')).toContainText('canceled');
  await expect(page.getByRole('link', {name:'Click here for Password Login'})).toBeVisible();
  await page.getByRole('link', {name:'Click here for Password Login'}).click();
  await expect(page.getByLabel('Password')).toBeVisible();

  const context = await page.context().browser().newContext();
  await context.addInitScript(() => Object.defineProperty(window, 'PublicKeyCredential', {value:undefined, configurable:true}));
  const unsupported = await context.newPage();
  await unsupported.goto(`${baseURL}/#/account`);
  await expect(unsupported.getByText('Passkeys are not available in this browser. Use password login instead.')).toBeVisible();
  await expect(unsupported.getByRole('button', {name:'Use a passkey'})).toBeHidden();
  await context.close();
});

test('tampered client origin fails and consumes the registration challenge', async ({page, browserName}) => {
  test.skip(browserName !== 'chromium', 'CDP virtual authenticators are Chromium-only.');
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  await addAuthenticator(client);
  await passwordLogin(page);
  const result = await page.evaluate(async () => {
    const account = await (await fetch('/api/bootstrap')).json();
    const start = await (await fetch('/api/passkeys/register/options', {method:'POST', headers:{'content-type':'application/json', 'x-csrf-token':account.csrf}, body:'{}'})).json();
    const response = await window.SimpleWebAuthnBrowser.startRegistration({optionsJSON:start.options});
    const original = response.response.clientDataJSON;
    const decode = value => JSON.parse(atob(value.replace(/-/g, '+').replace(/_/g, '/')));
    const encode = value => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const clientData = decode(original);
    clientData.origin = 'https://wrong-origin.example.test';
    response.response.clientDataJSON = encode(clientData);
    const submit = payload => fetch('/api/passkeys/register/verify', {method:'POST', headers:{'content-type':'application/json', 'x-csrf-token':account.csrf}, body:JSON.stringify({challengeId:start.challengeId, response:payload, name:'Tampered passkey'})});
    const tampered = await submit(response);
    response.response.clientDataJSON = original;
    const replay = await submit(response);
    return {tamperedStatus:tampered.status, tampered:await tampered.json(), replayStatus:replay.status, replay:await replay.json()};
  });
  expect(result.tamperedStatus).toBe(400);
  expect(result.tampered.code).toBe('PASSKEY_REGISTRATION_FAILED');
  expect(result.replayStatus).toBe(409);
  expect(result.replay.code).toBe('PASSKEY_REGISTRATION_EXPIRED');
});

test('a registered platform passkey signs in after the primary button is clicked', async ({page,browserName}) => {
  test.skip(browserName!=='chromium','CDP virtual authenticators are Chromium-only.');
  const client=await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  await addAuthenticator(client);
  await passwordLogin(page);
  await page.goto(`${baseURL}/#/account`);
  await page.getByLabel('Passkey name').fill('Automatic fixture');
  await page.getByRole('button',{name:'Add passkey'}).click();
  await expect(page.getByText('Automatic fixture',{exact:true})).toBeVisible();
  await page.locator('.account-actions').getByRole('button',{name:'Sign out'}).click();
  await expect(page.locator('#passkey-login')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/#\/account$/);
  await page.reload();
  await page.getByRole('button',{name:'Use a passkey'}).click();
  await expect(page).toHaveURL(/#\/home$/,{timeout:10000});
  await expect(page.getByRole('heading',{name:'Discover',exact:true})).toBeVisible();
});
