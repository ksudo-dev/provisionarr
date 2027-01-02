const fs = require('node:fs');
const https = require('node:https');

const ORIGIN = 'https://api.trakt.tv';
const TTL = 15 * 60 * 1000;
const TIMEOUT = 10000;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const ATTRIBUTION = Object.freeze({
  trakt: 'Discovery data provided by Trakt.',
  traktUrl: 'https://trakt.tv',
});

function failure(code = 'TRAKT_UNAVAILABLE') {
  const messages = {
    TRAKT_NOT_CONFIGURED: 'Trakt discovery is not configured.',
    TRAKT_CREDENTIAL_UNAVAILABLE: 'The Trakt discovery credential is unavailable.',
    TRAKT_RATE_LIMITED: 'Trakt discovery is temporarily rate limited. Try again shortly.',
  };
  return Object.assign(new Error(messages[code] || 'Trakt discovery is temporarily unavailable.'), { code });
}

function numberId(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function requestJson({ url, headers, signal }) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', headers, signal }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          response.destroy();
          req.destroy();
          reject(failure());
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', () => reject(failure()));
      response.on('end', () => {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = null;
        }
        resolve({ status: response.statusCode, body, headers: response.headers });
      });
    });
    req.on('error', () => reject(failure()));
    req.end();
  });
}

function normalize(raw, type) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !numberId(raw.ids?.tmdb) ||
    typeof raw.title !== 'string' ||
    !raw.title.trim()
  )
    return null;
  const tmdbId = numberId(raw.ids.tmdb),
    tvdbId = type === 'series' ? numberId(raw.ids.tvdb) : null;
  const release = type === 'movie' ? raw.released : raw.first_aired;
  const releaseDate =
    typeof release === 'string' &&
    /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(release) &&
    Number.isFinite(Date.parse(release))
      ? release
      : null;
  const year = Number(raw.year),
    rating = raw.rating == null ? null : Number(raw.rating);
  return {
    kind: type,
    serviceId: type === 'series' ? 'sonarr' : 'radarr',
    service: type === 'series' ? 'TV' : 'Movies',
    tmdbId,
    tvdbId,
    traktId: numberId(raw.ids.trakt),
    imdbId: /^tt\d+$/.test(raw.ids.imdb || '') ? raw.ids.imdb : null,
    identity: `${type}:tmdb:${tmdbId}`,
    title: raw.title.trim().slice(0, 240),
    year: Number.isInteger(year) && year >= 1800 && year <= 3000 ? year : null,
    releaseDate,
    overview: typeof raw.overview === 'string' ? raw.overview.slice(0, 4000) : '',
    rating: rating !== null && Number.isFinite(rating) && rating >= 0 && rating <= 10 ? rating : null,
    voteCount: Number.isSafeInteger(raw.votes) && raw.votes >= 0 ? raw.votes : 0,
    genreNames: Array.isArray(raw.genres)
      ? raw.genres
          .filter((genre) => typeof genre === 'string')
          .slice(0, 30)
          .map((genre) => genre.slice(0, 80))
      : [],
    requestable: false,
    requestUnavailableReason: 'This discovery title needs catalog validation before it can be requested.',
  };
}

function createTraktDiscovery({ clientIdFile = '', request = requestJson, now = Date.now } = {}) {
  const cache = new Map(),
    pending = new Map(),
    waiting = [];
  let active = 0,
    backoffUntil = 0,
    cacheBytes = 0;

  function credential() {
    if (!clientIdFile) throw failure('TRAKT_NOT_CONFIGURED');
    try {
      const stat = fs.statSync(clientIdFile);
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 16384) throw failure();
      const value = fs.readFileSync(clientIdFile, 'utf8').trim();
      if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) throw failure();
      return value;
    } catch {
      throw failure('TRAKT_CREDENTIAL_UNAVAILABLE');
    }
  }

  function pump() {
    while (active < 2 && waiting.length) {
      const job = waiting.shift();
      active++;
      Promise.resolve()
        .then(job.run)
        .then(job.resolve, job.reject)
        .finally(() => {
          active--;
          pump();
        });
    }
  }

  function limited(run) {
    if (waiting.length >= 32) return Promise.reject(failure());
    return new Promise((resolve, reject) => {
      waiting.push({ run, resolve, reject });
      pump();
    });
  }

  async function feed(type, rail, page, limit, refresh) {
    const collection = type === 'movie' ? 'movies' : 'shows';
    const path = `/${collection}/${rail === 'traktTrending' ? 'trending' : 'watched/weekly'}`;
    const url = new URL(path, ORIGIN);
    url.search = new URLSearchParams({
      extended: 'full',
      page: String(page),
      limit: String(limit),
    }).toString();
    const key = url.toString(),
      cached = cache.get(key);
    if (!refresh && cached && now() - cached.fetchedAt < TTL) return cached;
    if (pending.has(key)) return pending.get(key);
    const task = limited(async () => {
      if (now() < backoffUntil) throw failure('TRAKT_RATE_LIMITED');
      const headers = {
        accept: 'application/json',
        'Content-Type': 'application/json',
        'trakt-api-key': credential(),
        'trakt-api-version': '2',
        'User-Agent': 'Provisionarr/1.0.0',
      };
      const controller = new AbortController();
      let timeout;
      try {
        const response = await Promise.race([
          request({ url: key, headers, signal: controller.signal }),
          new Promise((_, reject) => {
            timeout = setTimeout(() => {
              controller.abort();
              reject(failure());
            }, TIMEOUT);
          }),
        ]);
        if (response.status === 429) {
          const header = response.headers?.get?.('retry-after') ?? response.headers?.['retry-after'];
          const seconds = Number(header) || (Date.parse(header) - now()) / 1000 || 60;
          backoffUntil = Math.max(
            backoffUntil,
            now() + Math.max(30, Number.isFinite(seconds) ? seconds : 60) * 1000,
          );
          throw failure('TRAKT_RATE_LIMITED');
        }
        if (
          response.status < 200 ||
          response.status >= 300 ||
          !Array.isArray(response.body) ||
          Buffer.byteLength(JSON.stringify(response.body)) > MAX_BODY
        )
          throw failure();
        const items = [],
          seen = new Set();
        for (const row of response.body.slice(0, limit)) {
          const item = normalize(row?.[type === 'movie' ? 'movie' : 'show'], type);
          if (!item || seen.has(item.identity)) continue;
          seen.add(item.identity);
          items.push(item);
        }
        const header =
          response.headers?.get?.('x-pagination-page-count') ?? response.headers?.['x-pagination-page-count'];
        const totalPages = Number(header),
          knownTotal = header != null && Number.isInteger(totalPages) && totalPages >= 0;
        const hasMore = knownTotal ? page < totalPages : response.body.length >= limit;
        const value = {
          items,
          hasMore,
          nextPage: hasMore && page < 500 ? page + 1 : null,
          fetchedAt: now(),
          bytes: Buffer.byteLength(JSON.stringify(items)),
        };
        if (cache.has(key)) {
          cacheBytes -= cache.get(key).bytes;
          cache.delete(key);
        }
        while (cache.size && (cache.size >= 128 || cacheBytes + value.bytes > MAX_CACHE_BYTES)) {
          const first = cache.keys().next().value;
          cacheBytes -= cache.get(first).bytes;
          cache.delete(first);
        }
        cache.set(key, value);
        cacheBytes += value.bytes;
        return value;
      } catch (error) {
        throw failure(error?.code === 'TRAKT_RATE_LIMITED' ? error.code : 'TRAKT_UNAVAILABLE');
      } finally {
        clearTimeout(timeout);
      }
    });
    pending.set(key, task);
    try {
      return await task;
    } finally {
      pending.delete(key);
    }
  }

  async function catalog({ type, limit = 60, page = 1, refresh = false } = {}) {
    if (!['movie', 'series'].includes(type)) throw new Error('Choose movies or TV shows.');
    limit = Math.max(1, Math.min(60, Number.parseInt(limit, 10) || 60));
    page = Math.max(1, Math.min(500, Number.parseInt(page, 10) || 1));
    const names = ['traktTrending', 'traktWatched'],
      rails = {},
      errors = {},
      times = [],
      pagination = {};
    const results = await Promise.allSettled(
      names.map((name) => feed(type, name, page, limit, refresh === true)),
    );
    results.forEach((result, index) => {
      const name = names[index];
      if (result.status === 'fulfilled') {
        rails[name] = result.value.items.map((item) => ({ ...item, genreNames: [...item.genreNames] }));
        times.push(result.value.fetchedAt);
        pagination[name] = { hasMore: result.value.hasMore, nextPage: result.value.nextPage };
      } else {
        rails[name] = [];
        errors[name] = failure(
          ['TRAKT_NOT_CONFIGURED', 'TRAKT_CREDENTIAL_UNAVAILABLE', 'TRAKT_RATE_LIMITED'].includes(
            result.reason?.code,
          )
            ? result.reason.code
            : 'TRAKT_UNAVAILABLE',
        ).message;
      }
    });
    const failed = Object.keys(errors).length,
      count = Object.values(rails).reduce((total, items) => total + items.length, 0);
    return {
      source: 'trakt',
      type,
      page,
      status: failed === names.length ? 'unavailable' : failed ? 'partial' : count ? 'ready' : 'empty',
      fetchedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
      rails,
      errors,
      pagination,
      attribution: { ...ATTRIBUTION },
    };
  }

  async function category({ type, category, page = 1, refresh = false } = {}) {
    if (!['movie', 'series'].includes(type) || !['traktTrending', 'traktWatched'].includes(category))
      throw new Error('Choose a supported discovery category.');
    page = Math.max(1, Math.min(500, Number.parseInt(page, 10) || 1));
    try {
      const result = await feed(type, category, page, 20, refresh === true);
      return {
        source: 'trakt',
        status: result.items.length ? 'ready' : 'empty',
        items: result.items.map((item) => ({ ...item, genreNames: [...item.genreNames] })),
        page,
        hasMore: result.hasMore,
        nextPage: result.nextPage,
        fetchedAt: new Date(result.fetchedAt).toISOString(),
        errors: {},
        attribution: { ...ATTRIBUTION },
      };
    } catch (error) {
      return {
        source: 'trakt',
        status: 'unavailable',
        items: [],
        page,
        hasMore: true,
        nextPage: page,
        fetchedAt: null,
        errors: {
          [category]: failure(error?.code === 'TRAKT_RATE_LIMITED' ? error.code : 'TRAKT_UNAVAILABLE')
            .message,
        },
        attribution: { ...ATTRIBUTION },
      };
    }
  }

  return { configured: () => Boolean(clientIdFile), catalog, category };
}

module.exports = { createTraktDiscovery };
