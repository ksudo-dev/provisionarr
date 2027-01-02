const { test: baseTest, expect } = require('@playwright/test');
const { readFileSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { fixture, listen } = require('./data-fixture');

const test = baseTest.extend({
  app: async ({ page: owner, browser }, use) => {
    const cleanup = [];
    const movies = [];
    const arrState = { reject: false, posts: 0 };
    const arr = http.createServer(async (req, res) => {
      const { pathname } = new URL(req.url, 'http://fixture.invalid');
      const send = (data, status = 200) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (pathname === '/api/v3/movie/lookup')
        return send([
          { title: 'Fixture movie', tmdbId: 217, year: 2026 },
          { title: 'Fixture sequel', tmdbId: 218, year: 2026 },
        ]);
      if (pathname === '/api/v3/rootfolder') return send([{ path: '/movies' }]);
      if (pathname === '/api/v3/qualityprofile') return send([{ id: 1, name: 'Fixture' }]);
      if (pathname === '/api/v3/queue') return send({ records: [], totalRecords: 0 });
      if (pathname === '/api/v3/movie') {
        if (req.method === 'GET') return send(movies);
        if (req.method === 'POST') {
          let payload = '';
          for await (const chunk of req) payload += chunk;
          const movie = { ...JSON.parse(payload), id: movies.length + 1 };
          arrState.posts++;
          if (arrState.reject) return send({ message: 'Read-only fixture' }, 403);
          movies.push(movie);
          return send(movie, 201);
        }
      }
      send([]);
    });
    const address = await listen(arr);
    const requester = await browser.newPage();
    try {
      const { base, file } = await fixture(
        { after: (fn) => cleanup.push(fn) },
        {
          RADARR_URL: address,
          SONARR_URL: address,
          PROWLARR_URL: address,
          PROVISIONARR_QBIT_URL: address,
          PROVISIONARR_SECURE_COOKIES: 'false',
        },
      );
      writeFileSync(
        file('users.json'),
        JSON.stringify([{ id: 'one', role: 'owner', username: 'owner', displayName: 'Fixture owner' }]),
      );
      await owner.context().addCookies([{ name: 'arr_session', value: 'fixture', url: base }]);
      const headers = { 'x-csrf-token': 'fixture' };
      const user = { username: 'fixture-tester', password: 'fixture-test-password' };
      expect((await owner.request.post(`${base}/api/admin/users`, { headers, data: user })).status()).toBe(
        201,
      );
      const settings = await owner.request.put(`${base}/api/admin/settings`, {
        headers,
        data: {
          pauseRequestsWhenStorageLow: false,
          userRequestLimitHourly: 0,
          userRequestLimit24Hours: 0,
        },
      });
      expect(settings.status()).toBe(200);
      const login = await requester.request.post(`${base}/api/auth/login`, { data: user });
      expect(login.status()).toBe(200);
      const userHeaders = { 'x-csrf-token': (await login.json()).csrf };
      const search = await (await requester.request.get(`${base}/api/search?q=Fixture&type=movie`)).json();
      const requestMovie = (title) =>
        requester.request.post(`${base}/api/requests`, {
          headers: userHeaders,
          data: { mediaRef: search.results.find((x) => x.title === title).mediaRef },
        });
      const ask = async (reason, held = null) => {
        const href = held?.allowanceRequestHref || '#/requests';
        await requester.goto(`${base}/${href}`);
        if (held) await requester.getByLabel('Waiting request').selectOption(held.requestId);
        await requester.getByLabel('Additional items').fill('2');
        await requester.getByLabel('Why do you need it?').fill(reason);
        await requester.getByRole('button', { name: 'Ask owner' }).click();
        await expect(requester.getByRole('button', { name: 'Allowance request pending' })).toBeDisabled();
        await owner.goto(`${base}/#/requests`);
        await expect(owner.locator('#allowance-queue')).toContainText(reason);
      };
      await use({
        base,
        owner,
        requester,
        requestMovie,
        ask,
        movies,
        arrState,
        userHeaders,
        ledger: () => JSON.parse(readFileSync(file('request-quotas.json'), 'utf8')),
      });
    } finally {
      await requester.close();
      for (const fn of cleanup.reverse()) await fn();
      arr.closeAllConnections();
      arr.close();
    }
  },
});

test('a linked allowance dispatches once across two owner tabs and covers only the approved item', async ({
  app,
}) => {
  const { requestMovie, requester, owner, base, movies, ask, ledger, userHeaders } = app;
  const held = await requestMovie('Fixture movie');
  expect(held.status()).toBe(202);
  const pending = await held.json();
  expect(pending.holdReason).toBe('quota_reached');
  expect(pending.allowanceRequestHref).toBe('#/requests');
  await ask('Fixture double feature', pending);
  expect(movies).toHaveLength(0);
  const id = await owner.locator('[data-allowance-id]').getAttribute('data-allowance-id');
  const endpoint = `${base}/api/admin/allowance-requests/${id}/decision`;
  const data = { decision: 'approve', approvedItems: 1, windows: ['hourly', 'twentyFourHours'], revision: 1 };
  expect((await requester.request.post(endpoint, { headers: userHeaders, data })).status()).toBe(403);
  expect((await owner.request.post(endpoint, { data })).status()).toBe(403);
  const second = await owner.context().newPage();
  await second.goto(`${base}/#/requests`);
  for (const tab of [owner, second]) {
    await expect(tab.locator('#allowance-queue')).toContainText('Fixture double feature');
    await tab.getByLabel('Approve up to 2').fill('1');
    await expect(tab.getByLabel('Past hour')).toBeChecked();
    await expect(tab.getByLabel('Past 24 hours')).toBeChecked();
  }
  const decide = async (tab) => {
    const response = tab.waitForResponse((r) => r.url().endsWith('/decision'));
    await tab.getByRole('button', { name: 'Approve', exact: true }).click();
    const result = await response;
    expect(result.status()).toBe(200);
    return result.json();
  };
  const decisions = await Promise.all([decide(owner), decide(second)]);
  expect(decisions.map((d) => d.dispatch.started).sort()).toEqual([false, true]);
  expect(decisions.map((d) => d.dispatch.attempted).sort()).toEqual([false, true]);
  for (const result of decisions) expect(result.allowanceRequest.state).toBe('partially_approved');
  await expect(owner.locator('#allowance-queue')).toContainText('No allowance requests');
  await requester.reload();
  await expect(requester.getByRole('button', { name: 'Ask owner' })).toBeEnabled();
  const quota = await (await requester.request.get(`${base}/api/quota`)).json();
  for (const key of ['hourly', 'twentyFourHours']) {
    expect(quota.usage.windows[key]).toMatchObject({ used: 0, grantCovered: 1 });
  }
  const next = await requestMovie('Fixture sequel');
  expect(next.status()).toBe(202);
  expect((await next.json()).holdReason).toBe('quota_reached');
  const state = ledger();
  expect(state.grants).toEqual([expect.objectContaining({ remainingItems: 0, consumedItems: 1 })]);
  expect(movies.map((movie) => movie.tmdbId)).toEqual([217]);
  expect(decisions.find((d) => d.dispatch.started).grant.remainingItems).toBe(0);
  expect(
    (
      await owner.request.post(endpoint, {
        headers: { 'x-csrf-token': 'fixture' },
        data: { ...data, decision: 'deny' },
      })
    ).status(),
  ).toBe(409);
  expect(app.arrState.posts).toBe(1);
});

for (const [action, state, toast] of [
  ['Approve', 'approved', 'Allowance approved.'],
  ['Deny', 'denied', 'Allowance denied.'],
]) {
  test(`${action} without a linked request reports the decision and skips dispatch`, async ({ app }) => {
    const { owner, ask, ledger } = app;
    await ask('Fixture marathon');
    await owner.getByRole('button', { name: action, exact: true }).click();
    await expect(owner.locator('#toast')).toHaveText(toast);
    await expect(owner.locator('#allowance-queue')).toContainText('No allowance requests');
    const saved = ledger();
    expect(saved.allowanceRequests[0].state).toBe(state);
    expect(saved.grants).toHaveLength(action === 'Approve' ? 1 : 0);
    if (action === 'Approve') expect(saved.grants[0].remainingItems).toBe(2);
    expect(app.arrState.posts).toBe(0);
  });
}
test('a refused dispatch preserves the approved balance and retires the decision form', async ({ app }) => {
  const { owner, ask, ledger, requestMovie, arrState } = app;
  arrState.reject = true;
  const held = await requestMovie('Fixture movie');
  await ask('Fixture retry', await held.json());
  const response = owner.waitForResponse((r) => r.url().endsWith('/decision'));
  await owner.getByRole('button', { name: 'Approve', exact: true }).click();
  const result = await response;
  expect(ledger().grants[0].remainingItems).toBe(2);
  expect(arrState.posts).toBe(1);
  expect(result.status()).toBe(200);
  expect((await result.json()).dispatch).toMatchObject({ attempted: true, started: false });
  await expect(owner.locator('#toast')).toContainText('Check Requests before retrying');
  await expect(owner.locator('#allowance-queue')).toContainText('No allowance requests');
});
