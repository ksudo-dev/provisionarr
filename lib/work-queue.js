'use strict';

function limitConcurrency(limit, backlog = 256) {
  const waiting = [];
  let active = 0;
  return async function run(operation) {
    if (active < limit) active++;
    else {
      if (waiting.length >= backlog)
        throw Object.assign(new Error('Upstream service busy. Retry shortly.'), { statusCode: 503 });
      await new Promise((resolve) => waiting.push(resolve));
    }
    try {
      return await operation();
    } finally {
      if (waiting.length) waiting.shift()();
      else active--;
    }
  };
}

function createAdmissionQueue() {
  const tails = new Map();
  return async function run(userId, item, operation) {
    // All seasons share the same upstream series, including the first add.
    const keys = [
      'user:' + userId,
      item.tmdbId && (item.serviceId || item.service) === 'radarr' ? 'movie:' + item.tmdbId : 'sonarr',
    ];
    const previous = keys.map((key) => tails.get(key));
    const { promise, resolve } = Promise.withResolvers();
    for (const key of keys) tails.set(key, promise);
    await Promise.all(previous);
    try {
      return await operation();
    } finally {
      for (const key of keys) if (tails.get(key) === promise) tails.delete(key);
      resolve();
    }
  };
}

module.exports = { limitConcurrency, createAdmissionQueue };
