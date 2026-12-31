const assert = require('node:assert/strict');
const test = require('node:test');
const {startFixture, origin, privateHost} = require('./fixtures/https-redirect.cjs');

const privateIPv4 = (octets, port = 3000) => `${octets.join('.')}:${port}`;

test('private IP app navigation redirects to the configured HTTPS origin without caching', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  for (const host of [privateIPv4([10,0,0,2]), privateIPv4([172,16,0,2]), privateHost, privateIPv4([100,64,0,2]), '[fd00::2]:3000']) {
    for (const target of ['/', '/index.html?source=bookmark&next=%2Fsettings']) {
      const response = await fixture.request(target, host);
      assert.equal(response.status, 302);
      assert.equal(response.headers.location, origin + target);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.headers['set-cookie'], undefined);
      assert.equal(response.body.length, 0);
    }
  }
  assert.equal((await fixture.request('/', privateHost, 'HEAD')).status, 302);
});

test('canonical hostname, loopback and unrelated hosts do not redirect', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  for (const host of ['provisionarr.example.test', 'localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'other.example.test', '203.0.113.10:3000']) {
    const response = await fixture.request('/', host);
    assert.equal(response.status, 200);
    assert.equal(response.headers.location, undefined);
  }
  const bootstrap = await fixture.request('/api/bootstrap', 'provisionarr.example.test');
  assert.equal(JSON.parse(bootstrap.body).passkeysEnabled, true);
});

test('API calls, assets and writes keep their existing handling', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  for (const target of ['/api/bootstrap', '/app.js', '/vendor/simplewebauthn-browser.js']) {
    const response = await fixture.request(target);
    assert.equal(response.status, 200);
    assert.equal(response.headers.location, undefined);
  }
  const unauthorized = await fixture.request('/api/requests', privateHost, 'POST');
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.location, undefined);
  assert.equal((await fixture.request('/', privateHost, 'POST')).headers.location, undefined);
});

test('forwarded headers cannot choose the redirect destination or create a proxy loop', async t => {
  const fixture = await startFixture();
  t.after(fixture.close);
  const response = await fixture.request('/?next=https%3A%2F%2Funrelated.example', privateHost, 'GET', {
    'x-forwarded-host':'unrelated.example', 'x-forwarded-proto':'https'
  });
  assert.equal(response.headers.location, origin + '/?next=https%3A%2F%2Funrelated.example');
  const canonical = await fixture.request('/', 'provisionarr.example.test', 'GET', {'x-forwarded-host':privateHost});
  assert.equal(canonical.status, 200);
});

test('deployments without configured passkeys retain IP access', async t => {
  const fixture = await startFixture(false);
  t.after(fixture.close);
  const response = await fixture.request('/');
  assert.equal(response.status, 200);
  assert.equal(response.headers.location, undefined);
});

test('a configured IP origin does not redirect to itself', async t => {
  const fixture = await startFixture(true, `https://${privateHost}`);
  t.after(fixture.close);
  const response = await fixture.request('/');
  assert.equal(response.status, 200);
  assert.equal(response.headers.location, undefined);
});
