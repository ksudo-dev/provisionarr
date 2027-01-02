const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = (name) => path.join(root, name);
  const env = {
    PROVISIONARR_CONFIG_ROOT: root,
    PROVISIONARR_MEDIA_ROOT: root,
    PROVISIONARR_REQUEST_LOG: file('requests.json'),
    NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
    NODE_OPTIONS: process.env.NODE_OPTIONS,
  };
  const boot = () =>
    spawnSync(process.execPath, ['-e', "require('./server')"], {
      cwd: path.resolve(__dirname, '..'),
      env,
      encoding: 'utf8',
    });
  return { file, env, boot };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, options = {}) {
  const { file, env } = workspace(t);
  const key = crypto.createHash('sha256').update('fixture').digest('hex');
  const session = { csrf: 'fixture', userId: 'one', role: 'owner', expires: Date.now() + 60000 };
  fs.writeFileSync(file('sessions.json'), JSON.stringify([[key, session]]));
  fs.writeFileSync(file('users.json'), JSON.stringify([{ id: 'one', role: 'owner' }]));
  const probe = http.createServer();
  const base = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server.js')], {
    env: { ...env, PORT: new URL(base).port, ...options },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      child.kill();
      await once(child, 'exit');
    }
  });
  const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  assert.match(output.toString(), /listening/);
  const request = (route, method = 'GET', cookie = 'arr_session=fixture') =>
    fetch(base + '/api/' + route, {
      method,
      headers: { cookie, 'x-csrf-token': 'fixture' },
      signal: AbortSignal.timeout(5000),
    });
  return { request, file, base };
}

module.exports = { fixture, listen, workspace };
