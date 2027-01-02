const test = require('node:test');
const assert = require('node:assert/strict');
const { limitConcurrency, createAdmissionQueue } = require('../lib/work-queue');
const { createResponseCache } = require('../lib/response-cache');

test('one user or media target serializes while independent movies proceed', async () => {
  const run = createAdmissionQueue();
  const first = { serviceId: 'radarr', tmdbId: 10 },
    second = { serviceId: 'radarr', tmdbId: 20 };
  const gate = Promise.withResolvers(),
    events = [];
  const tasks = [
    run('a', first, async () => {
      events.push('first');
      await gate.promise;
      throw new Error('fixture');
    }),
    run('b', first, () => events.push('same movie')),
    run('a', second, () => events.push('same user')),
    run('c', { serviceId: 'radarr', tmdbId: 30 }, () => events.push('independent')),
  ];
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ['first', 'independent']);
  gate.resolve();
  const settled = await Promise.allSettled(tasks);
  assert.equal(settled[0].status, 'rejected');
  assert.deepEqual(events.slice(2), ['same movie', 'same user']);
});

test('upstream work and backlog are bounded and errors release slots', async () => {
  const run = limitConcurrency(2, 1);
  const gate = Promise.withResolvers();
  const tasks = [run(() => gate.promise), run(() => gate.promise), run(() => 42)];
  await assert.rejects(
    run(() => false),
    { statusCode: 503 },
  );
  gate.reject(new Error('fixture'));
  assert.equal((await Promise.allSettled(tasks))[2].value, 42);
  assert.equal(await run(() => 7), 7);
});

test('invalidated results cannot overwrite newer entries and expired values are evicted', async () => {
  let now = 0;
  const { cachedAsync, responseCache, sweep } = createResponseCache(2, () => now);
  const gate = Promise.withResolvers();
  const slow = cachedAsync('a', 10, () => gate.promise);
  responseCache.clear();
  assert.equal(await cachedAsync('a', 10, () => 2), 2);
  gate.resolve(1);
  assert.equal(await slow, 1);
  assert.equal(await cachedAsync('a', 10, () => 3), 2);
  await cachedAsync('b', 10, () => 4);
  await cachedAsync('c', 20, () => 5);
  assert.equal(responseCache.size, 2);
  now = 10;
  sweep();
  assert.deepEqual([...responseCache.keys()], ['c']);
});
