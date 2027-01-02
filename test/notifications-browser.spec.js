const fs = require('node:fs');
const { test, expect } = require('@playwright/test');
const { fixture } = require('./data-fixture');

test('mark all read updates the inbox and survives a reload without changing another user', async ({
  page,
}) => {
  const cleanup = [];
  try {
    const { file, base } = await fixture({ after: (fn) => cleanup.push(fn) });
    const path = file('notification-state.json');
    const note = {
      userId: 'one',
      id: 'available',
      title: 'Example title',
      type: 'available',
      message: 'Ready to watch.',
      read: false,
      createdAt: new Date().toISOString(),
    };
    const other = { ...note, id: 'other', userId: 'two' };
    fs.writeFileSync(
      path,
      JSON.stringify({ notifications: [note, { ...note, id: 'failed', type: 'failed' }, other] }),
    );
    await page.context().addCookies([{ name: 'arr_session', value: 'fixture', url: base }]);
    await page.route('**/api/health', (route) => route.fulfill({ json: {} }));
    const pending = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(
      '**/api/notifications?limit=1',
      async (route) => {
        const response = await route.fetch();
        pending.resolve();
        await release.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.goto(base + '/#/notifications');
    const markAll = page.getByRole('button', { name: 'Mark all read' });
    const status = page.locator('#notification-status');
    const badge = page.locator('#notification-count');
    const dots = page.locator('.notification-dot:visible');
    await expect(status).toHaveText('2 unread');
    await pending.promise;
    await expect(badge).toHaveText('2');
    await expect(dots).toHaveCount(2);
    await page.route(
      '**/api/notifications/read',
      (route) => route.fulfill({ status: 503, json: { error: 'Try again.' } }),
      { times: 1 },
    );
    await markAll.click();
    await expect(status).toHaveText('Try again.');
    await expect(markAll).toBeEnabled();
    await expect(dots).toHaveCount(2);
    await markAll.click();
    await expect(status).toHaveText('All notifications read.');
    await expect(markAll).toBeDisabled();
    const badgeResponse = page.waitForResponse('**/api/notifications?limit=1');
    release.resolve();
    await (await badgeResponse).finished();
    await expect(badge).toHaveText('0');
    await expect(dots).toHaveCount(0);
    expect(JSON.parse(fs.readFileSync(path)).notifications.map((item) => item.read)).toEqual([
      true,
      true,
      false,
    ]);
    await page.reload();
    await expect(status).toHaveText('All notifications read.');
    await expect(markAll).toBeDisabled();
    await expect(page.locator('.notification-row.read')).toHaveCount(2);
    await expect(page.locator('.notification-state')).toHaveText(['Read', 'Read']);
    await expect(dots).toHaveCount(0);
  } finally {
    for (const run of cleanup.reverse()) await run();
  }
});
