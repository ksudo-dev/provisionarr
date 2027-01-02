const {test, expect} = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

let root;
let app;
let sonarr;
let radarr;
let baseURL;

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
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`Provisionarr did not become ready at ${url}`);
}

function json(response, status, body) {
  response.writeHead(status, {'content-type':'application/json'});
  response.end(JSON.stringify(body));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (error) { reject(error); } });
    request.on('error', reject);
  });
}

function arrFixture(kind) {
  const state = {movies:[]};
  const server = http.createServer(async (request, response) => {
    const route = new URL(request.url, 'http://fixture.invalid').pathname;
    if (String(request.headers['x-api-key'] || '') !== `fixture-${kind}-key`) return json(response, 401, {});
    if (route === '/api/v3/rootfolder') return json(response, 200, [{id:1, path:kind === 'sonarr' ? '/tv' : '/movies'}]);
    if (route === '/api/v3/qualityprofile') return json(response, 200, [{id:1, name:'Fixture'}]);
    if (route === '/api/v3/health') return json(response, 200, []);
    if (route === '/api/v3/system/status') return json(response, 200, {appName:kind, version:'fixture-1'});
    if (route === '/api/v3/queue') return json(response, 200, {totalRecords:0, records:[]});
    if (route === '/api/v3/downloadclient') return json(response, 200, []);
    if (route === '/api/v3/downloadclient/testall') return json(response, 200, []);
    if (route === '/api/v3/series/lookup' || route === '/api/v3/series') return json(response, 200, []);
    if (route === '/api/v3/movie/lookup') return json(response, 200, [{id:900, tmdbId:9001, title:'Fixture Movie', year:2025, monitored:false, hasFile:false}]);
    if (route === '/api/v3/movie' && request.method === 'GET') return json(response, 200, state.movies);
    if (route === '/api/v3/movie' && request.method === 'POST') {
      const movie = {...await readJson(request), id:42, hasFile:false};
      state.movies.push(movie);
      return json(response, 201, movie);
    }
    return json(response, 404, {});
  });
  return server;
}

test.beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-first-run-browser-'));
  const [appPort, sonarrPort, radarrPort] = await Promise.all(Array.from({length:3}, unusedPort));
  sonarr = arrFixture('sonarr');
  radarr = arrFixture('radarr');
  await Promise.all([
    new Promise(resolve => sonarr.listen(sonarrPort, '127.0.0.1', resolve)),
    new Promise(resolve => radarr.listen(radarrPort, '127.0.0.1', resolve))
  ]);
  baseURL = `http://127.0.0.1:${appPort}`;
  app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env:{
      ...process.env,
      PORT:String(appPort),
      PROVISIONARR_LISTEN_HOST:'127.0.0.1',
      PROVISIONARR_SECURE_COOKIES:'false',
      PROVISIONARR_CONFIG_ROOT:root,
      PROVISIONARR_MEDIA_ROOT:root,
      PROVISIONARR_MIN_FREE_GB:'1',
      PROVISIONARR_MIN_FREE_PERCENT:'1',
      PROVISIONARR_REQUEST_LOG:path.join(root, 'requests.json'),
      PROVISIONARR_USERS_FILE:path.join(root, 'users.json'),
      PROVISIONARR_SETTINGS_FILE:path.join(root, 'settings.json'),
      PROVISIONARR_ADMIN_FILE:path.join(root, 'admin.json'),
      PROVISIONARR_AUDIT_FILE:path.join(root, 'audit.jsonl'),
      PROVISIONARR_SESSION_FILE:path.join(root, 'sessions.json'),
      PROVISIONARR_QUOTA_FILE:path.join(root, 'request-quotas.json'),
      SONARR_URL:`http://127.0.0.1:${sonarrPort}`,
      SONARR_API_KEY:'fixture-sonarr-key',
      RADARR_URL:`http://127.0.0.1:${radarrPort}`,
      RADARR_API_KEY:'fixture-radarr-key'
    },
    stdio:'ignore'
  });
  await waitFor(`${baseURL}/api/bootstrap`);
});

test.afterAll(async () => {
  app?.kill();
  sonarr?.close();
  radarr?.close();
  if (app && app.exitCode === null) await new Promise(resolve => app.once('exit', resolve));
  if (root) fs.rmSync(root, {recursive:true, force:true});
});

test('empty data reaches owner setup, ordinary-user search, request, and status', async ({page}) => {
  await page.goto(baseURL);
  await expect(page.getByRole('heading', {name:'Choose your administrator password'})).toBeVisible();
  await page.getByLabel('Setup token').fill(fs.readFileSync(path.join(root, 'setup-token.txt'), 'utf8').trim());
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Display name').fill('Fixture Owner');
  await page.getByLabel('New password').fill('fixture-owner-password');
  await page.getByRole('button', {name:'Create administrator account'}).click();
  await expect(page).toHaveURL(/#\/admin$/);
  expect(fs.existsSync(path.join(root, 'setup-token.txt'))).toBe(false);

  await page.goto(`${baseURL}/#/settings?section=users`);
  const userForm = page.locator('#user-form');
  await userForm.getByLabel('Username').fill('tester');
  await userForm.getByLabel('Display name').fill('Fixture Tester');
  await userForm.getByLabel('Temporary password').fill('fixture-user-password');
  await userForm.getByRole('button', {name:'Add user'}).click();
  await expect(page.getByText('@tester')).toBeVisible();
  await page.getByRole('button', {name:'Sign out'}).click();

  await expect(page.locator('#login-form')).toBeVisible();
  await page.getByLabel('Username').fill('tester');
  await page.getByLabel('Password').fill('fixture-user-password');
  await page.locator('#login-form').getByRole('button', {name:'Sign in'}).click();
  await expect(page).toHaveURL(/#\/home$/);

  const submitted = await page.evaluate(async () => {
    const bootstrap = await (await fetch('/api/bootstrap')).json();
    const search = await (await fetch('/api/search?q=Fixture%20Movie&type=movie')).json();
    const response = await fetch('/api/requests', {
      method:'POST',
      headers:{'content-type':'application/json', 'x-csrf-token':bootstrap.csrf},
      body:JSON.stringify({mediaRef:search.results[0].mediaRef})
    });
    return {status:response.status, body:await response.json()};
  });
  expect(submitted.status).toBe(201);
  expect(submitted.body.accepted).toBe(true);

  await page.goto(`${baseURL}/#/requests`);
  await expect(page.getByText('Fixture Movie')).toBeVisible();
  await expect(page.locator('.request-status').getByText('Requested', {exact:true})).toBeVisible();
});
