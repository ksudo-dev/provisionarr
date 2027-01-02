const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const preload = path.join(__dirname, 'coverage-exit.cjs');
const report = 'coverage/backend.lcov';
const tests = fs.readdirSync('test').filter((file) => file.endsWith('.test.js'));
if (!tests.length) throw new Error('No Node tests found');

fs.mkdirSync('coverage', { recursive: true });
const result = spawnSync(
  process.execPath,
  [
    '--experimental-test-coverage',
    '--test-coverage-include=server.js',
    '--test-coverage-include=lib/**/*.js',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=lcov',
    `--test-reporter-destination=${report}`,
    '--test',
    ...tests.map((file) => path.join('test', file)),
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require="${preload}"` },
  },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

// Node 22 silently omits unloaded files, including server.js when fixture coverage is lost.
const sources = fs.readdirSync('lib', { recursive: true }).filter((file) => file.endsWith('.js'));
const expected = new Set(['server.js', ...sources.map((file) => path.join('lib', file))]);
for (const line of fs.readFileSync(report, 'utf8').split('\n')) {
  if (line.startsWith('SF:')) expected.delete(path.normalize(line.slice(3).trim()));
}
if (expected.size) throw new Error(`Missing backend coverage for ${[...expected].join(', ')}`);
