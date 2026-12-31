const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

test('server administrator checks deliver while email is disabled and preserve ordinary inbox behavior', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-alert-server-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const bodies = [];
  const receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {bodies.push(JSON.parse(body)); res.end();});
  });
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => receiver.close(resolve)));
  process.env.PROVISIONARR_REQUEST_LOG = path.join(root, 'requests.json');
  process.env.PROVISIONARR_MEDIA_ROOT = root;
  process.env.PROVISIONARR_ADMIN_WEBHOOK_FILE = path.join(root, 'endpoint');
  fs.writeFileSync(process.env.PROVISIONARR_ADMIN_WEBHOOK_FILE, `http://127.0.0.1:${receiver.address().port}/api/webhook/${'c'.repeat(64)}`, {mode: 0o600});
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify([{id: 'u', role: 'user', preferences: {}}, {id: 'o', role: 'owner', preferences: {}}]));
  fs.writeFileSync(path.join(root, 'requests.json'), JSON.stringify([{id: '1', service: 'Fixture', title: 'Private request', requestedBy: 'u', status: 'failed'}]));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({notificationsEnabled: false, minFreeGb: 1e12, minFreePercent: 1}));
  const {checkNotifications, checkAdminAlerts} = require('../server');
  await checkAdminAlerts();
  assert.deepEqual(bodies.map(x => x.type), ['request_failed', 'storage_low']);
  await checkNotifications();
  const inbox = JSON.parse(fs.readFileSync(path.join(root, 'notification-state.json')));
  assert.equal(inbox.emailQueue.length, 0);
  assert.deepEqual(inbox.notifications.filter(x => x.type === 'failed').map(x => x.userId).sort(), ['o', 'u']);
  await checkAdminAlerts();
  assert.equal(bodies.length, 2);
  assert.ok(bodies.every(x => Object.keys(x).sort().join(',') === 'event_id,type,version'));
});
