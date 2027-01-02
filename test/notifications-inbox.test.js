const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./data-fixture');

test('the notification count and mark all read include rows beyond the page limit', async (t) => {
  const { file, request, base } = await fixture(t);
  const inbox = file('notification-state.json');
  const notifications = Array.from({ length: 205 }, (_, index) => ({
    userId: 'one',
    id: String(index),
    read: false,
  }));
  const other = { userId: 'two', id: 'other', read: false };
  const emailQueue = [{ id: 'pending' }];
  fs.writeFileSync(inbox, JSON.stringify({ notifications: [...notifications, other], emailQueue }));
  const data = await (await request('notifications?limit=1')).json();
  assert.equal(data.notifications.length, 1);
  assert.equal(data.unread, 205);
  const mark = async (body) => {
    const response = await fetch(base + '/api/notifications/read', {
      method: 'POST',
      headers: {
        cookie: 'arr_session=fixture',
        'x-csrf-token': 'fixture',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return (await response.json()).unread;
  };
  assert.equal(await mark({ ids: ['0', 'other'] }), 204);
  assert.equal(await mark({ all: true }), 0);
  assert.equal((await (await request('notifications?limit=1')).json()).unread, 0);
  const saved = JSON.parse(fs.readFileSync(inbox));
  assert.deepEqual(saved.notifications, [...notifications.map((item) => ({ ...item, read: true })), other]);
  assert.deepEqual(saved.emailQueue, emailQueue);
});
