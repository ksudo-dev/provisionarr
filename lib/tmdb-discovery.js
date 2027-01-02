const fs = require('node:fs');
const https = require('node:https');

const ORIGIN = 'https://api.themoviedb.org';
const FEED_TTL = 15 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const TIMEOUT = 10000;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const ATTRIBUTION = Object.freeze({
  tmdb: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
  justWatch: 'Streaming availability data provided by JustWatch.',
  tmdbUrl: 'https://www.themoviedb.org',
  justWatchUrl: 'https://www.justwatch.com',
});

function failure(code = 'TMDB_UNAVAILABLE') {
  const message =
    {
      TMDB_NOT_CONFIGURED: 'Movie and TV discovery is not configured.',
      TMDB_CREDENTIAL_UNAVAILABLE:
        'The discovery credential is unavailable. Ask the administrator to check setup.',
      TMDB_RATE_LIMITED: 'The discovery provider is temporarily rate limited. Try again shortly.',
    }[code] || 'The discovery provider is temporarily unavailable.';
  return Object.assign(new Error(message), { code });
}

function imageUrl(value, size) {
  return typeof value === 'string' && /^\/[a-z0-9_-]+\.(?:jpe?g|png|webp|svg)$/i.test(value)
    ? `https://image.tmdb.org/t/p/${size}${value}`
    : null;
}

function numberId(value) {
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

function createTmdbDiscovery({ tokenFile = '', request = requestJson, now = Date.now } = {}) {
  const cache = new Map(),
    pending = new Map(),
    waiting = [];
  let active = 0,
    backoffUntil = 0,
    cacheBytes = 0;

  function token() {
    if (!tokenFile) throw failure('TMDB_NOT_CONFIGURED');
    try {
      const stat = fs.statSync(tokenFile);
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 16384) throw failure();
      const value = fs.readFileSync(tokenFile, 'utf8').trim();
      if (!value || !/^[A-Za-z0-9._-]+$/.test(value)) throw failure();
      return value;
    } catch {
      throw failure('TMDB_CREDENTIAL_UNAVAILABLE');
    }
  }

  function pump() {
    while (active < 4 && waiting.length) {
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
    if (waiting.length >= 256) return Promise.reject(failure());
    return new Promise((resolve, reject) => {
      waiting.push({ run, resolve, reject });
      pump();
    });
  }

  async function fetchData(path, parameters, ttl = FEED_TTL, refresh = false) {
    if (
      !/^\/3\/(?:trending\/(?:movie|tv)\/(?:day|week)|discover\/(?:movie|tv)|genre\/(?:movie|tv)\/list|watch\/providers\/(?:movie|tv|regions)|(?:movie|tv)\/[1-9]\d*(?:\/watch\/providers)?|collection\/[1-9]\d*|tv\/[1-9]\d*\/(?:external_ids|season\/\d+)|find\/[1-9]\d*)$/.test(
        path,
      )
    )
      throw failure();
    const url = new URL(path, ORIGIN);
    for (const [key, value] of Object.entries(parameters || {}).sort(([a], [b]) => a.localeCompare(b)))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const key = url.toString(),
      cached = cache.get(key);
    if (!refresh && cached && now() - cached.fetchedAt < ttl) return cached;
    if (pending.has(key)) return pending.get(key);
    const task = limited(async () => {
      if (now() < backoffUntil) throw failure('TMDB_RATE_LIMITED');
      const headers = { accept: 'application/json', Authorization: `Bearer ${token()}` },
        controller = new AbortController();
      let timeout;
      try {
        const response = await Promise.race([
          request({ url: url.toString(), headers, signal: controller.signal }),
          new Promise((_, reject) => {
            timeout = setTimeout(() => {
              controller.abort();
              reject(failure());
            }, TIMEOUT);
          }),
        ]);
        if (response.status === 429) {
          const header = response.headers?.get?.('retry-after') ?? response.headers?.['retry-after'];
          const delay = Number(header) || (Date.parse(header) - now()) / 1000 || 60;
          backoffUntil = now() + Math.max(30, Math.min(900, delay)) * 1000;
          throw failure('TMDB_RATE_LIMITED');
        }
        if (response.status === 404) throw failure('TMDB_NOT_FOUND');
        if (
          response.status < 200 ||
          response.status >= 300 ||
          !response.body ||
          typeof response.body !== 'object' ||
          Array.isArray(response.body)
        )
          throw failure();
        const bytes = Buffer.byteLength(JSON.stringify(response.body));
        if (bytes > MAX_BODY) throw failure();
        const value = { data: response.body, fetchedAt: now(), bytes };
        if (cache.has(key)) {
          cacheBytes -= cache.get(key).bytes;
          cache.delete(key);
        }
        while (cache.size && (cache.size >= 512 || cacheBytes + bytes > MAX_CACHE_BYTES)) {
          const oldest = cache.keys().next().value;
          cacheBytes -= cache.get(oldest).bytes;
          cache.delete(oldest);
        }
        cacheBytes += bytes;
        cache.set(key, value);
        return value;
      } catch (error) {
        throw failure(
          ['TMDB_RATE_LIMITED', 'TMDB_CREDENTIAL_UNAVAILABLE', 'TMDB_NOT_FOUND'].includes(error.code)
            ? error.code
            : 'TMDB_UNAVAILABLE',
        );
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

  function options(input = {}) {
    if (!['movie', 'series'].includes(input.type)) throw new Error('Choose movies or TV shows.');
    const region = String(input.region || 'US').toUpperCase();
    if (!/^[A-Z]{2}$/.test(region)) throw new Error('Choose a two-letter region.');
    const provider = input.provider == null || input.provider === '' ? null : numberId(input.provider);
    const genre = input.genre == null || input.genre === '' ? null : numberId(input.genre);
    if (
      (input.provider != null && input.provider !== '' && !provider) ||
      (input.genre != null && input.genre !== '' && !genre)
    )
      throw new Error('Choose a valid discovery filter.');
    return {
      type: input.type,
      apiType: input.type === 'series' ? 'tv' : 'movie',
      region,
      provider,
      genre,
      page: Math.max(1, Math.min(500, Number.parseInt(input.page, 10) || 1)),
      limit: Math.max(1, Math.min(60, Number.parseInt(input.limit, 10) || 12)),
      includeUpcoming: input.includeUpcoming === true,
      resolveExternalIds: input.resolveExternalIds !== false,
      refresh: input.refresh === true,
    };
  }

  function normalize(raw, settings) {
    const id = numberId(raw.id),
      title = settings.type === 'series' ? raw.name : raw.title;
    if (!id || !String(title || '').trim() || raw.adult === true) return null;
    const releaseDate = settings.type === 'series' ? raw.first_air_date : raw.release_date;
    if (
      !settings.includeUpcoming &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(releaseDate || '') ||
        !Number.isFinite(Date.parse(releaseDate)) ||
        Date.parse(releaseDate) > now())
    )
      return null;
    const genres = Array.isArray(raw.genre_ids) ? raw.genre_ids.map(numberId).filter(Boolean) : [];
    if (settings.genre && !genres.includes(settings.genre)) return null;
    return {
      kind: settings.type,
      serviceId: settings.type === 'series' ? 'sonarr' : 'radarr',
      service: settings.type === 'series' ? 'TV' : 'Movies',
      tmdbId: id,
      identity: `${settings.type}:tmdb:${id}`,
      title: String(title).trim().slice(0, 240),
      year: Number.parseInt(String(releaseDate || '').slice(0, 4), 10) || null,
      releaseDate: releaseDate || null,
      poster: imageUrl(raw.poster_path, 'w500'),
      backdrop: imageUrl(raw.backdrop_path, 'w1280'),
      rating: Number.isFinite(Number(raw.vote_average)) ? Number(raw.vote_average) : null,
      voteCount: Math.max(0, Number(raw.vote_count) || 0),
      overview: String(raw.overview || '').slice(0, 4000),
      genres,
      requestable: settings.type === 'movie',
    };
  }

  async function onProvider(item, settings) {
    const result = await fetchData(
      `/3/${settings.apiType}/${item.tmdbId}/watch/providers`,
      {},
      FEED_TTL,
      settings.refresh,
    );
    const availability = result.data.results?.[settings.region];
    return (
      Array.isArray(availability?.flatrate) &&
      availability.flatrate.some((provider) => numberId(provider.provider_id) === settings.provider)
    );
  }

  async function externalIds(item) {
    if (item.kind !== 'series') return item;
    if (!numberId(item.tmdbId))
      return {
        ...item,
        tvdbId: null,
        requestable: false,
        requestUnavailableReason: 'This show has no usable catalog identifier.',
      };
    try {
      const result = await fetchData(`/3/tv/${item.tmdbId}/external_ids`, {}, DAY);
      const tvdbId = numberId(result.data.tvdb_id);
      return {
        ...item,
        tvdbId,
        imdbId: /^tt\d+$/.test(result.data.imdb_id || '') ? result.data.imdb_id : null,
        requestable: Boolean(tvdbId),
        requestUnavailableReason: tvdbId
          ? null
          : 'This show is not linked to a TVDB identifier, so it cannot be requested yet.',
      };
    } catch {
      return {
        ...item,
        tvdbId: null,
        requestable: false,
        requestUnavailableReason: 'The show identifier lookup is temporarily unavailable. Try again shortly.',
      };
    }
  }

  async function rail(name, settings) {
    const today = new Date(now()).toISOString().slice(0, 10),
      since = new Date(now() - 90 * DAY).toISOString().slice(0, 10);
    const date = settings.type === 'movie' ? 'primary_release_date' : 'first_air_date';
    const parameters = { language: 'en-US', page: settings.page };
    let path = `/3/trending/${settings.apiType}/week`;
    if (name !== 'trending') {
      path = `/3/discover/${settings.apiType}`;
      Object.assign(parameters, {
        include_adult: false,
        sort_by:
          name === 'topRated'
            ? 'vote_average.desc'
            : name === 'newReleases'
              ? `${date}.desc`
              : 'popularity.desc',
      });
      if (!settings.includeUpcoming) parameters[`${date}.lte`] = today;
      if (name === 'topRated') parameters['vote_count.gte'] = 200;
      if (name === 'newReleases')
        Object.assign(parameters, { [`${date}.gte`]: since, [`${date}.lte`]: today, 'vote_count.gte': 5 });
      if (settings.genre) parameters.with_genres = settings.genre;
      if (settings.provider)
        Object.assign(parameters, {
          watch_region: settings.region,
          with_watch_providers: settings.provider,
          with_watch_monetization_types: 'flatrate',
        });
    }
    const unique = new Map(),
      times = [];
    let warning = null,
      nextPage = settings.page,
      hasMore = true;
    for (
      let page = settings.page;
      page < Math.min(501, settings.page + Math.ceil(settings.limit / 20));
      page++
    ) {
      try {
        const result = await fetchData(path, { ...parameters, page }, FEED_TTL, settings.refresh);
        if (!Array.isArray(result.data.results)) throw failure();
        times.push(result.fetchedAt);
        const totalPages = Number(result.data.total_pages);
        hasMore =
          result.data.results.length > 0 &&
          (!Number.isInteger(totalPages) || totalPages < 0 || page < totalPages);
        nextPage = hasMore && page < 500 ? page + 1 : null;
        for (const raw of result.data.results.slice(0, 100)) {
          const item = normalize(raw, settings);
          if (!item || (name === 'newReleases' && (item.releaseDate < since || item.releaseDate > today)))
            continue;
          unique.set(item.identity, item);
        }
        if (!result.data.results.length || page >= Number(result.data.total_pages || 500)) break;
      } catch (error) {
        if (!times.length) throw error;
        warning = error.message;
        break;
      }
    }
    let items = [...unique.values()];
    if (name === 'trending' && settings.provider) {
      const matches = await Promise.all(items.map((item) => onProvider(item, settings)));
      items = items.filter((_, index) => matches[index]);
    }
    items = items.slice(0, settings.limit);
    if (settings.resolveExternalIds) items = await Promise.all(items.map(externalIds));
    return { items, fetchedAt: Math.min(...times), warning, hasMore, nextPage };
  }

  async function catalog(input) {
    const settings = options(input),
      names = ['trending', 'popular', 'topRated', 'newReleases'];
    const results = await Promise.allSettled(names.map((name) => rail(name, settings)));
    const rails = {},
      errors = {},
      times = [];
    results.forEach((result, index) => {
      const name = names[index];
      rails[name] = result.status === 'fulfilled' ? result.value.items : [];
      if (result.status === 'rejected')
        errors[name] =
          result.reason?.code === 'TMDB_NOT_CONFIGURED'
            ? failure('TMDB_NOT_CONFIGURED').message
            : result.reason?.message || failure().message;
      else {
        times.push(result.value.fetchedAt);
        if (result.value.warning) errors[name] = result.value.warning;
      }
    });
    const failed = Object.keys(errors).length,
      count = Object.values(rails).reduce((sum, items) => sum + items.length, 0);
    return {
      status:
        failed === names.length && !count ? 'unavailable' : failed ? 'partial' : count ? 'ready' : 'empty',
      source: 'tmdb',
      type: settings.type,
      region: settings.region,
      provider: settings.provider,
      page: settings.page,
      fetchedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
      rails,
      errors,
      attribution: { ...ATTRIBUTION },
    };
  }

  async function providers(input) {
    const settings = options(input),
      result = await fetchData(
        `/3/watch/providers/${settings.apiType}`,
        { language: 'en-US', watch_region: settings.region },
        DAY,
      );
    if (!Array.isArray(result.data.results)) throw failure();
    const items = result.data.results
      .filter((item) => numberId(item.provider_id) && item.provider_name)
      .map((item) => ({
        id: numberId(item.provider_id),
        name: String(item.provider_name).slice(0, 120),
        logo: imageUrl(item.logo_path, 'w92'),
        displayPriority: Number(item.display_priorities?.[settings.region] ?? item.display_priority ?? 999),
      }));
    items.sort((a, b) => a.displayPriority - b.displayPriority || a.name.localeCompare(b.name));
    return {
      status: 'ready',
      source: 'tmdb',
      type: settings.type,
      region: settings.region,
      fetchedAt: new Date(result.fetchedAt).toISOString(),
      items,
      attribution: { ...ATTRIBUTION },
    };
  }

  async function category(input) {
    if (!['trending', 'popular', 'topRated', 'newReleases'].includes(input.category))
      throw new Error('Choose a supported discovery category.');
    const settings = options({ ...input, limit: 20, resolveExternalIds: false });
    try {
      const result = await rail(input.category, settings);
      return {
        source: 'tmdb',
        status: result.warning ? 'partial' : result.items.length ? 'ready' : 'empty',
        items: result.items,
        page: settings.page,
        hasMore: result.hasMore,
        nextPage: result.nextPage,
        fetchedAt: new Date(result.fetchedAt).toISOString(),
        errors: result.warning ? { [input.category]: result.warning } : {},
        attribution: { ...ATTRIBUTION },
      };
    } catch (error) {
      return {
        source: 'tmdb',
        status: 'unavailable',
        items: [],
        page: settings.page,
        hasMore: true,
        nextPage: settings.page,
        fetchedAt: null,
        errors: {
          [input.category]: failure(error?.code === 'TMDB_RATE_LIMITED' ? error.code : 'TMDB_UNAVAILABLE')
            .message,
        },
        attribution: { ...ATTRIBUTION },
      };
    }
  }

  async function regions() {
    const result = await fetchData('/3/watch/providers/regions', { language: 'en-US' }, DAY);
    if (!Array.isArray(result.data.results)) throw failure();
    return {
      status: 'ready',
      fetchedAt: new Date(result.fetchedAt).toISOString(),
      items: result.data.results
        .filter((item) => /^[A-Z]{2}$/.test(item.iso_3166_1))
        .map((item) => ({
          code: item.iso_3166_1,
          name: String(item.english_name || item.native_name || item.iso_3166_1).slice(0, 120),
        })),
    };
  }

  async function genres(input) {
    const settings = options(input),
      result = await fetchData(`/3/genre/${settings.apiType}/list`, { language: 'en-US' }, DAY);
    if (!Array.isArray(result.data.genres)) throw failure();
    return {
      status: 'ready',
      source: 'tmdb',
      type: settings.type,
      fetchedAt: new Date(result.fetchedAt).toISOString(),
      items: result.data.genres
        .filter((item) => numberId(item.id) && item.name)
        .map((item) => ({ id: numberId(item.id), name: String(item.name).slice(0, 120) })),
    };
  }

  async function hydrate(ids, input) {
    const settings = options(input);
    const candidates = [...new Set((Array.isArray(ids) ? ids : []).map(numberId).filter(Boolean))].slice(
      0,
      30,
    );
    const times = [],
      items = [],
      deadline = now() + 12000;
    let failedCount = 0;
    for (let offset = 0; offset < candidates.length; offset += 4) {
      if (now() >= deadline) {
        failedCount += candidates.length - offset;
        break;
      }
      const results = await Promise.allSettled(
        candidates.slice(offset, offset + 4).map(async (id) => {
          const result = await fetchData(
            `/3/${settings.apiType}/${id}`,
            {
              language: 'en-US',
              ...(settings.type === 'series' ? { append_to_response: 'external_ids' } : {}),
            },
            DAY,
          );
          if (numberId(result.data.id) !== id) throw failure();
          times.push(result.fetchedAt);
          const item = normalize(
            { ...result.data, genre_ids: (result.data.genres || []).map((genre) => genre.id) },
            settings,
          );
          if (!item) return null;
          if (settings.provider) {
            if (now() >= deadline) throw failure();
            if (!(await onProvider(item, settings))) return null;
          }
          if (settings.type !== 'series') return item;
          const tvdbId = numberId(result.data.external_ids?.tvdb_id);
          return {
            ...item,
            tvdbId,
            externalIdsResolved: true,
            requestable: Boolean(tvdbId),
            requestUnavailableReason: tvdbId
              ? ''
              : 'This show is not linked to a TVDB identifier, so it cannot be requested yet.',
          };
        }),
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          if (result.reason?.code !== 'TMDB_NOT_FOUND') failedCount++;
        } else if (result.value) items.push(result.value);
      }
    }
    return {
      items,
      failedCount,
      fetchedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
      attribution: { ...ATTRIBUTION },
    };
  }

  async function details({ type, id, source = 'tmdb' } = {}) {
    const settings = options({ type, includeUpcoming: true });
    let tmdbId = numberId(id);
    if (!tmdbId || !['tmdb', 'tvdb'].includes(source) || (source === 'tvdb' && type !== 'series'))
      throw failure();
    if (source === 'tvdb') {
      const found = await fetchData(`/3/find/${tmdbId}`, { external_source: 'tvdb_id' }, DAY);
      const matches = found.data.tv_results;
      if (!Array.isArray(matches) || matches.length !== 1 || !numberId(matches[0].id)) throw failure();
      tmdbId = numberId(matches[0].id);
    }
    const result = await fetchData(`/3/${settings.apiType}/${tmdbId}`, {
      language: 'en-US',
      append_to_response: 'credits,external_ids',
    });
    const raw = result.data;
    if (numberId(raw.id) !== tmdbId) throw failure();
    const item = normalize({ ...raw, genre_ids: (raw.genres || []).map((genre) => genre.id) }, settings);
    if (!item) throw failure();
    const tvdbId = numberId(raw.external_ids?.tvdb_id);
    if (source === 'tvdb' && tvdbId !== numberId(id)) throw failure();
    return {
      ...item,
      tvdbId,
      imdbId: /^tt\d+$/.test(raw.imdb_id || raw.external_ids?.imdb_id || '')
        ? raw.imdb_id || raw.external_ids.imdb_id
        : null,
      requestable: type === 'movie' || Boolean(tvdbId),
      collection:
        type === 'movie' && numberId(raw.belongs_to_collection?.id)
          ? {
              id: numberId(raw.belongs_to_collection.id),
              name: String(raw.belongs_to_collection.name || '')
                .trim()
                .slice(0, 240),
            }
          : null,
      requestUnavailableReason:
        type === 'series' && !tvdbId
          ? 'This show is not linked to a TVDB identifier, so it cannot be requested yet.'
          : '',
      runtimeMinutes:
        Number(raw.runtime || raw.episode_run_time?.[0] || raw.last_episode_to_air?.runtime) || null,
      genreNames: (raw.genres || []).map((genre) => String(genre.name || '').slice(0, 120)).filter(Boolean),
      tagline: String(raw.tagline || '').slice(0, 500),
      cast: (raw.credits?.cast || []).slice(0, 24).map((person) => ({
        name: String(person.name || '').slice(0, 120),
        character: String(person.character || '').slice(0, 160),
        profile: imageUrl(person.profile_path, 'w185'),
      })),
      studioNames: (raw.production_companies || raw.networks || [])
        .map((studio) => String(studio.name || '').slice(0, 120))
        .filter(Boolean)
        .slice(0, 20),
      seasons: (raw.seasons || [])
        .filter((season) => Number.isInteger(season.season_number) && season.season_number >= 0)
        .map((season) => ({
          seasonNumber: season.season_number,
          name: String(season.name || ''),
          overview: String(season.overview || '').slice(0, 4000),
          poster: imageUrl(season.poster_path, 'w500'),
          episodeCount: Number(season.episode_count) || 0,
        })),
      source: 'tmdb',
      fetchedAt: new Date(result.fetchedAt).toISOString(),
      attribution: { ...ATTRIBUTION },
    };
  }

  async function collectionData(path, { refresh = false } = {}) {
    if (typeof path !== 'string' || !/^\/3\/(?:movie|collection)\/[1-9]\d*$/.test(path)) throw failure();
    const result = await fetchData(path, { language: 'en-US' }, FEED_TTL, refresh === true);
    return structuredClone(result.data);
  }

  return {
    configured: () => Boolean(tokenFile),
    catalog,
    category,
    providers,
    regions,
    genres,
    details,
    hydrate,
    collectionData,
    resolve: externalIds,
  };
}

module.exports = { createTmdbDiscovery };
