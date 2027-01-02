const test = require('node:test');
const assert = require('node:assert/strict');
const { diskStatus } = require('../lib/storage');

test('storage accounts for reserved blocks and uses unrounded bytes for the hold', async () => {
  const inspect = async () => ({ blocks: 110, bfree: 30, bavail: 20, bsize: 1073741824 });
  const settings = { minFreeGb: 20, minFreePercent: 20 };
  const status = await diskStatus('fixture', settings, inspect);
  assert.equal(status.freePercent, 20);
  assert.equal(status.freeGb, 20);
  assert.equal(status.low, false);
  assert.equal((await diskStatus('fixture', { ...settings, minFreeGb: 20.01 }, inspect)).low, true);
  assert.equal((await diskStatus('fixture', { ...settings, minFreePercent: 21 }, inspect)).low, true);
});

test('storage reports unreadable volumes as low without blocking other work', async () => {
  const gate = Promise.withResolvers();
  const pending = diskStatus('fixture', {}, () => gate.promise);
  await new Promise((resolve) => setImmediate(resolve));
  gate.reject(new Error('fixture unavailable'));
  assert.equal((await pending).low, true);
  assert.ok((await diskStatus('fixture', {}, async () => ({ blocks: 0 }))).error);
  assert.ok((await diskStatus(__dirname, { minFreeGb: 0, minFreePercent: 0 })).total > 0);
});
