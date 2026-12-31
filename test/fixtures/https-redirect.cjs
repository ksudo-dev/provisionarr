const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

const origin = 'https://provisionarr.example.test';
const privateHost = `${[192,168,50,10].join('.')}:3000`;

async function startFixture(passkeysEnabled = true, configuredOrigin = origin) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provisionarr-redirect-'));
  const salt = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(root, 'users.json'), JSON.stringify([{id:'fixture-owner', username:'fixture-owner', role:'owner', salt,
    hash:crypto.scryptSync('synthetic-redirect-password', salt, 64).toString('hex')}]));
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const env = {...process.env, PORT:String(port), PROVISIONARR_LISTEN_HOST:'127.0.0.1',
    PROVISIONARR_CONFIG_ROOT:root, PROVISIONARR_REQUEST_LOG:path.join(root, 'requests.json'),
    PROVISIONARR_USERS_FILE:path.join(root, 'users.json'), PROVISIONARR_SETTINGS_FILE:path.join(root, 'settings.json'),
    PROVISIONARR_ADMIN_FILE:path.join(root, 'admin.json'), PROVISIONARR_SESSION_FILE:path.join(root, 'sessions.json'),
    PROVISIONARR_PASSKEYS_FILE:path.join(root, 'passkeys.json'), PROVISIONARR_AUDIT_FILE:path.join(root, 'audit.jsonl'),
    PROVISIONARR_WEBAUTHN_ORIGIN:passkeysEnabled ? configuredOrigin : '',
    PROVISIONARR_WEBAUTHN_RP_ID:passkeysEnabled ? new URL(configuredOrigin).hostname : '',
    PROVISIONARR_ACCESS_CODE:'', ARR_HOME_ACCESS_CODE:'',
    SONARR_URL:'http://127.0.0.1:65534', RADARR_URL:'http://127.0.0.1:65534'};
  const child = spawn(process.execPath, [path.join(__dirname, '../../server.js')], {env, stdio:'ignore'});
  const request = (target = '/', host = privateHost, method = 'GET', headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({hostname:'127.0.0.1', port, path:target, method, headers:{host, ...headers}}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end();
  });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await stopped;
    }
    fs.rmSync(root, {recursive:true, force:true});
  };
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await request('/api/bootstrap')).status === 200) return {request, close, origin:configuredOrigin};
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  await close();
  throw new Error('Redirect fixture did not start');
}

module.exports = {startFixture, origin, privateHost};
