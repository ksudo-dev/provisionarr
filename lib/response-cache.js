'use strict';

function createResponseCache(limit = 256, clock = Date.now) {
  const responseCache = new Map();
  function sweep() {
    const now = clock();
    for (const [key, value] of responseCache)
      if (!value.promise && value.expires <= now) responseCache.delete(key);
  }
  async function cachedAsync(key, ttlMs, factory) {
    const hit = responseCache.get(key);
    if (hit?.promise) return hit.promise;
    if (hit && hit.expires > clock()) return hit.value;
    responseCache.delete(key);
    if (responseCache.size >= limit) sweep();
    if (responseCache.size >= limit) {
      for (const [old, entry] of responseCache)
        if (!entry.promise) {
          responseCache.delete(old);
          break;
        }
    }
    if (responseCache.size >= limit) return factory();
    const promise = Promise.resolve().then(factory);
    responseCache.set(key, { promise });
    try {
      const value = await promise;
      if (responseCache.get(key)?.promise === promise)
        responseCache.set(key, { value, expires: clock() + ttlMs });
      return value;
    } catch (error) {
      if (responseCache.get(key)?.promise === promise) responseCache.delete(key);
      throw error;
    }
  }
  return { responseCache, cachedAsync, sweep };
}
module.exports = { createResponseCache };
