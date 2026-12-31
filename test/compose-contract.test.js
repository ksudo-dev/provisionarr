const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const compose = fs.readFileSync(path.join(__dirname, '..', 'compose.yaml'), 'utf8');

test('Compose forwards documented orchestration paths and keeps a secure cookie fallback', () => {
  assert.match(compose, /PROVISIONARR_ORCHESTRATION_CONNECTIONS_FILE: "\$\{PROVISIONARR_ORCHESTRATION_CONNECTIONS_FILE:-\/data\/orchestration-connections\.json\}"/);
  assert.match(compose, /PROVISIONARR_ORCHESTRATION_BACKUP_ROOT: "\$\{PROVISIONARR_ORCHESTRATION_BACKUP_ROOT:-\/data\/orchestration-backups\}"/);
  assert.match(compose, /PROVISIONARR_SECURE_COOKIES: "\$\{PROVISIONARR_SECURE_COOKIES:-true\}"/);
});
