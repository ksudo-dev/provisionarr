const TTL = 15 * 60 * 1000;
const MAX_MOVIES = 100;
const MAX_ENTRIES = 128;

function failure() {
  return Object.assign(
    new Error('Collection membership could not be verified. Request this movie only or try again later.'),
    { code: 'COLLECTION_UNAVAILABLE', statusCode: 502 },
  );
}

function id(value) {
  return /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

function normalizeCollection(raw, selectedId, source) {
  const collectionId = id(source === 'radarr' ? raw?.tmdbId : raw?.id);
  const name = source === 'radarr' ? raw?.title : raw?.name;
  const parts = source === 'radarr' ? raw?.movies : raw?.parts;
  if (
    !collectionId ||
    typeof name !== 'string' ||
    !name.trim() ||
    !Array.isArray(parts) ||
    !parts.length ||
    parts.length > MAX_MOVIES
  )
    throw failure();
  const movies = new Map();
  for (const part of parts) {
    const tmdbId = id(source === 'radarr' ? part?.tmdbId : part?.id);
    if (!tmdbId || typeof part?.title !== 'string' || !part.title.trim() || part.adult === true)
      throw failure();
    const date = part.release_date || part.releaseDate;
    const releaseDate =
      /^\d{4}-\d{2}-\d{2}$/.test(date || '') && Number.isFinite(Date.parse(date)) ? date : null;
    const year = Number(part.year || releaseDate?.slice(0, 4));
    const movie = {
      tmdbId,
      title: part.title.trim().slice(0, 240),
      year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null,
      releaseDate,
      excluded: part.isExcluded === true,
    };
    if (movies.has(tmdbId) && JSON.stringify(movies.get(tmdbId)) !== JSON.stringify(movie)) throw failure();
    movies.set(tmdbId, movie);
  }
  if (!movies.has(selectedId)) throw failure();
  return { id: collectionId, name: name.trim().slice(0, 240), source, movies: [...movies.values()] };
}

function createMovieCollections({ radarr, tmdb, now = Date.now } = {}) {
  const cache = new Map(),
    pending = new Map();

  async function fromRadarr(movieId, hint) {
    let collectionId = hint;
    if (!collectionId) {
      const lookup = await radarr(`/api/v3/movie/lookup?term=tmdb:${movieId}`);
      if (
        !Number.isInteger(lookup?.status) ||
        lookup.status < 200 ||
        lookup.status >= 300 ||
        !Array.isArray(lookup.data)
      )
        throw failure();
      const matches = lookup.data.filter((movie) => id(movie.tmdbId) === movieId);
      if (matches.length !== 1) throw failure();
      collectionId = id(matches[0].collection?.tmdbId);
      if (!collectionId) {
        if (matches[0].collection === null) return null;
        throw failure();
      }
    }
    const response = await radarr(`/api/v3/collection?tmdbId=${collectionId}`);
    if (
      !Number.isInteger(response?.status) ||
      response.status < 200 ||
      response.status >= 300 ||
      !Array.isArray(response.data)
    )
      throw failure();
    const matches = response.data.filter((collection) => id(collection.tmdbId) === collectionId);
    if (matches.length !== 1) throw failure();
    return normalizeCollection(matches[0], movieId, 'radarr');
  }

  async function fromTmdb(movieId, refresh) {
    const movie = await tmdb(`/3/movie/${movieId}`, { refresh });
    if (id(movie?.id) !== movieId) throw failure();
    if (movie.belongs_to_collection === null) return null;
    const collectionId = id(movie.belongs_to_collection?.id);
    if (!collectionId) throw failure();
    const collection = await tmdb(`/3/collection/${collectionId}`, { refresh });
    if (id(collection?.id) !== collectionId) throw failure();
    return normalizeCollection(collection, movieId, 'tmdb');
  }

  async function resolve({ tmdbId, collectionId, refresh = false } = {}) {
    const movieId = id(tmdbId),
      hint = collectionId == null ? null : id(collectionId);
    if (!movieId || (collectionId != null && !hint))
      throw Object.assign(new Error('Choose a valid movie and collection.'), {
        code: 'COLLECTION_INVALID',
        statusCode: 400,
      });
    const key = `${movieId}:${hint || ''}`,
      cached = cache.get(key);
    if (!refresh && cached && now() - cached.at < TTL) return structuredClone(cached.value);
    if (pending.has(key)) return structuredClone(await pending.get(key));
    if (pending.size >= MAX_ENTRIES) throw failure();
    const task = (async () => {
      let result,
        radarrNone = false;
      if (typeof radarr === 'function') {
        try {
          result = await fromRadarr(movieId, hint);
          radarrNone = result === null;
        } catch {}
        if (result) {
          if (typeof tmdb === 'function' && result.movies.some((movie) => !movie.releaseDate)) {
            let catalog;
            try {
              catalog = await fromTmdb(movieId, refresh);
            } catch {
              return result;
            }
            if (!catalog || catalog.id !== result.id) throw failure();
            const excluded = new Set(
              result.movies.filter((movie) => movie.excluded).map((movie) => movie.tmdbId),
            );
            return {
              ...catalog,
              movies: catalog.movies.map((movie) => ({ ...movie, excluded: excluded.has(movie.tmdbId) })),
            };
          }
          return result;
        }
      }
      if (typeof tmdb === 'function') {
        try {
          return await fromTmdb(movieId, refresh);
        } catch {
          throw failure();
        }
      }
      if (radarrNone) return null;
      throw failure();
    })();
    pending.set(key, task);
    try {
      const value = await task;
      cache.delete(key);
      while (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
      cache.set(key, { at: now(), value });
      return structuredClone(value);
    } finally {
      pending.delete(key);
    }
  }

  return { resolve };
}

module.exports = { createMovieCollections };
