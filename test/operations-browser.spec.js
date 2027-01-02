const path = require('node:path');
const { test, expect } = require('@playwright/test');

async function start(page, name, readOnly = false) {
  const requests = [];
  const row = {
    id: 'radarr-1',
    service: 'Movies',
    title: 'A long release title ' + 'x'.repeat(80),
    progress: 100,
    state: 'importBlocked',
    canRecheck: true,
    canDelete: true,
    canReplace: true,
    error: 'File is not an upgrade.',
  };
  const alerts = [
    {
      service: row.service,
      title: row.title,
      message: row.error,
      downloadId: row.id,
      state: row.state,
      controls: row,
    },
    { service: 'TV', message: 'Indexer unavailable' },
  ];
  let queue = [row],
    fail = false;
  const responses = {
    '/api/bootstrap': { adminConfigured: true, authenticated: true, user: { role: 'owner' } },
    '/api/admin/overview': {
      alerts,
      readOnly,
      library: {},
      storage: {},
      requestCounts: {},
      downloads: { rows: [row] },
    },
    '/api/health': { alerts, readOnly, disk: {} },
    '/api/integration': { services: [] },
    '/api/admin/diagnostics': { memory: {}, state: {} },
    '/api/proposals': { proposal: { warning: 'Delete this test release?', id: 'one' } },
    '/api/proposals/one/confirm': { message: 'Removed.' },
  };
  await page.route('**/*', (route) => {
    const request = route.request(),
      { pathname } = new URL(request.url());
    if (pathname === '/api/downloads')
      return route.fulfill(
        fail
          ? { status: 503, json: { error: 'offline' } }
          : { json: { checkedAt: new Date().toISOString(), rows: queue, readOnly } },
      );
    if (pathname.startsWith('/api/')) {
      if (request.method() === 'POST') requests.push([pathname, request.postDataJSON()]);
      return route.fulfill({ json: responses[pathname] || {} });
    }
    if (pathname.startsWith('/vendor/')) return route.fulfill({ contentType: 'text/javascript', body: '' });
    return route.fulfill({
      path: path.join(__dirname, '../public', pathname === '/' ? 'index.html' : pathname),
    });
  });
  await page.goto('http://fixture.invalid/#/' + name);
  return {
    requests,
    setRows: (rows) => {
      queue = rows;
    },
    failure: (value) => {
      fail = value;
    },
    row,
  };
}

test('polling keeps the row, focus and previous result across a failed refresh', async ({ page }) => {
  await page.clock.install();
  const fixture = await start(page, 'downloads');
  const button = page.getByRole('button', { name: 'Delete', exact: true });
  await button.focus();
  const row = await page.locator('[data-download]').elementHandle();
  fixture.setRows([{ ...fixture.row, state: 'downloading', progress: 54, error: '' }]);
  await page.clock.fastForward(15100);
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '54');
  expect(await row.evaluate((node) => node.isConnected)).toBe(true);
  await expect(button).toBeFocused();
  fixture.failure(true);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText(/previous results/)).toBeVisible();
  await expect(button).toBeVisible();
  fixture.failure(false);
  fixture.setRows([]);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(button).toHaveCount(0);
});

for (const name of ['admin', 'status', 'downloads']) {
  test(name + ' gives the owner separate, confirmed recovery actions', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    const { requests } = await start(page, name);
    await expect(page.getByText('File is not an upgrade.')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[0][1]).toEqual({ downloadId: 'radarr-1', action: 'delete' });
    expect(requests[1][0]).toMatch(/cancel$/);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /search for replacement/i }).click();
    await expect.poll(() => requests.length).toBe(4);
    expect(requests[2][1].action).toBe('refetch');
    expect(requests[3][0]).toMatch(/confirm$/);
  });
}

test('the preview displays live queue reasons with all write controls disabled', async ({ page }) => {
  const { requests } = await start(page, 'downloads', true);
  await expect(page.getByText(/Read-only queue/)).toBeVisible();
  await expect(page.locator('.queue-action:disabled')).toHaveCount(3);
  expect(requests).toEqual([]);
});
