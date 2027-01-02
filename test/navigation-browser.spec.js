const path = require('node:path');
const { test, expect } = require('@playwright/test');

test('download progress is accessible and a delayed refresh cannot replace Help', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const responses = {
    '/api/bootstrap': {
      authenticated: true,
      adminConfigured: true,
      user: { role: 'owner', displayName: 'Fixture' },
    },
    '/api/downloads': {
      checkedAt: new Date().toISOString(),
      rows: [{ id: 'movie', title: 'Fixture film', progress: 45, state: 'downloading' }],
    },
    '/api/downloads/movie/recheck': { message: 'Recheck scheduled' },
  };
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/api/')) return route.fulfill({ json: responses[pathname] || {} });
    if (pathname.startsWith('/vendor/')) return route.fulfill({ contentType: 'text/javascript', body: '' });
    const asset = pathname === '/' ? 'index.html' : pathname;
    return route.fulfill({ path: path.join(__dirname, '../public', asset) });
  });
  await page.goto('http://fixture.invalid/#/downloads');
  const bar = page.getByRole('progressbar', { name: 'Download progress for Fixture film' });
  await expect(bar).toHaveAttribute('aria-valuenow', '45');
  await page.clock.pauseAt(new Date('2026-01-01T01:00:00Z'));
  await page.getByRole('button', { name: 'Recheck' }).click();
  await expect(page.locator('#toast')).toHaveText('Recheck scheduled');
  await page.evaluate(() => {
    location.hash = '#/help';
  });
  const heading = page.getByRole('heading', { name: 'Using Provisionarr' });
  await expect(heading).toBeVisible();
  await page.clock.fastForward(16000);
  await expect(page).toHaveURL(/#\/help$/);
  await expect(heading).toBeVisible();
  expect(errors).toEqual([]);
});
