const {test, expect} = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {startFixture, privateHost} = require('./fixtures/https-redirect.cjs');

let fixture, sourceServer, targetServer, root, source, origin;
const visited = [];
test.use({ignoreHTTPSErrors:true});

test.beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-redirect-tls-'));
  const key = path.join(root, 'key.pem'), cert = path.join(root, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'], {stdio:'ignore'});
  const forward = host => async (req, res) => {
    visited.push({host, target:req.url});
    const response = await fixture.request(req.url, host, req.method);
    res.writeHead(response.status, response.headers);
    res.end(response.body);
  };
  targetServer = https.createServer({key:fs.readFileSync(key), cert:fs.readFileSync(cert)}, (req, res) => forward(new URL(origin).host)(req, res));
  await new Promise(resolve => targetServer.listen(0, '127.0.0.1', resolve));
  origin = `https://localhost:${targetServer.address().port}`;
  fixture = await startFixture(true, origin);
  sourceServer = http.createServer(forward(privateHost));
  await new Promise(resolve => sourceServer.listen(0, '127.0.0.1', resolve));
  source = `http://127.0.0.1:${sourceServer.address().port}`;
});

test.afterAll(async () => {
  for (const server of [sourceServer, targetServer]) if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await fixture?.close();
  if (root) fs.rmSync(root, {recursive:true, force:true});
});

test('IP-host navigation preserves the account return route and shows passkey sign-in', async ({page}) => {
  visited.length = 0;
  const hash = '#/account?returnTo=%23%2Fsettings';
  await page.goto(source + '/?source=bookmark' + hash);
  await expect(page).toHaveURL(origin + '/?source=bookmark' + hash);
  await expect(page.getByRole('button', {name:'Use a passkey'})).toBeVisible();
  expect(visited[0]).toEqual({host:privateHost, target:'/?source=bookmark'});
  expect(visited.filter(request => request.host === new URL(origin).host && request.target === '/?source=bookmark')).toHaveLength(1);
});
