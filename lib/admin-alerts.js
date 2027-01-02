const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

function webhookUrl(value) {
  let target;
  try {
    target = new URL(value);
  } catch {
    throw new Error('Invalid administrator webhook configuration');
  }
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const [a, b] = host.split('.').map(Number);
  const privateIp =
    net.isIP(host) === 4
      ? a === 10 ||
        a === 127 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      : net.isIP(host) === 6 && (host === '::1' || host.startsWith('fc') || host.startsWith('fd'));
  if (
    !privateIp ||
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    !/^\/api\/webhook\/[A-Za-z0-9_-]{32,128}$/.test(target.pathname)
  ) {
    throw new Error('Administrator webhook requires a private IP and Home Assistant webhook path');
  }
  return target;
}

function sendWebhook(target, event, timeout = 7000) {
  return new Promise((resolve, reject) => {
    const transport = target.protocol === 'https:' ? https : http;
    const request = transport.request(
      target,
      { method: 'POST', timeout, headers: { 'content-type': 'application/json' } },
      (response) => {
        response.resume();
        if (response.statusCode >= 200 && response.statusCode < 300) resolve();
        else reject(new Error('Administrator webhook was not accepted'));
      },
    );
    request.on('timeout', () => request.destroy(new Error('Administrator webhook timed out')));
    request.on('error', () => reject(new Error('Administrator webhook transport failed')));
    request.end(JSON.stringify({ version: 1, type: event.type, event_id: event.event_id }));
  });
}

function createAdminAlerts({
  endpointFile,
  stateFile,
  send = sendWebhook,
  now = Date.now,
  report = (message) => console.error(message),
}) {
  let running = false;
  const save = (state) => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const temporary = `${stateFile}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(temporary, stateFile);
  };
  const load = () => {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!state.items || typeof state.items !== 'object' || !Array.isArray(state.queue)) throw new Error();
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return { items: {}, diskLow: false, queue: [] };
      // Fail closed rather than replaying alerts after damaged state.
      throw new Error('Administrator alert state is unreadable');
    }
  };
  return async function check({ requests = null, disk = null } = {}) {
    if (!endpointFile || running) return;
    running = true;
    try {
      if (fs.statSync(endpointFile).mode & 0o077)
        throw new Error('Administrator webhook file must be private');
      const target = webhookUrl(fs.readFileSync(endpointFile, 'utf8').trim());
      const state = load();
      const enqueue = (type) => {
        if (!state.queue.some((event) => event.type === type))
          state.queue.push({
            type,
            event_id: crypto.randomBytes(16).toString('hex'),
            attempts: 0,
            nextAttempt: 0,
          });
      };
      if (Array.isArray(requests)) {
        const items = {};
        for (const item of requests) {
          const key = crypto
            .createHash('sha256')
            .update(JSON.stringify([item.service, item.arrId || item.title, item.requestedBy || 'owner']))
            .digest('hex');
          const status = item.displayStatus || item.status;
          items[key] = status;
          if (status === 'failed' && state.items[key] !== 'failed') enqueue('request_failed');
        }
        state.items = items;
      }
      if (disk) {
        if (disk.low && !state.diskLow) enqueue('storage_low');
        state.diskLow = Boolean(disk.low);
      }
      // Persist stable event IDs before attempting delivery so retries survive a restart.
      save(state);
      for (const event of [...state.queue]) {
        if (event.nextAttempt > now()) continue;
        try {
          await send(target, event);
        } catch {
          event.attempts = Math.min(10, event.attempts + 1);
          event.nextAttempt = now() + Math.min(3600000, 60000 * 2 ** (event.attempts - 1));
          save(state);
          report('Administrator alert pending; private webhook delivery failed.');
          continue;
        }
        state.queue = state.queue.filter((queued) => queued.event_id !== event.event_id);
        save(state);
      }
    } catch {
      report('Administrator alerts unavailable; check private endpoint file and alert state.');
    } finally {
      running = false;
    }
  };
}

module.exports = { createAdminAlerts, webhookUrl, sendWebhook };
