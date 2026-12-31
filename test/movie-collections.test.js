const test = require('node:test');
const assert = require('node:assert/strict');
const {createMovieCollections} = require('../lib/movie-collections');

const movie = (tmdbId, extra = {}) => ({tmdbId, title: `Fixture movie ${tmdbId}`, year: 2020, ...extra});
const collection = (extra = {}) => ({id: 7, tmdbId: 100, title: 'Fixture collection', movies: [movie(1), movie(2)], ...extra});
const ok = data => ({status: 200, data});

test('Radarr exact collection membership wins without using TMDB or leaking paths', async () => {
  const calls = [], resolver = createMovieCollections({radarr: async path => {
    calls.push(path);
    return path.includes('/lookup') ? ok([movie(1, {collection: {tmdbId: 100}})]) : ok([collection({rootFolderPath: '/private/movies', movies: [movie(1, {releaseDate: '2020-01-01'}), movie(2, {isExcluded: true, releaseDate: '2020-02-01'})]})]);
  }, tmdb: async () => { throw new Error('TMDB must not run'); }});
  const result = await resolver.resolve({tmdbId: 1});
  assert.deepEqual(calls, ['/api/v3/movie/lookup?term=tmdb:1', '/api/v3/collection?tmdbId=100']);
  assert.equal(result.id, 100);
  assert.equal(result.source, 'radarr');
  assert.deepEqual(result.movies.map(row => row.tmdbId), [1, 2]);
  assert.equal(result.movies[1].excluded, true);
  assert.doesNotMatch(JSON.stringify(result), /rootFolderPath|private/);
});

test('known collection hints avoid movie lookup but still require selected movie membership', async () => {
  const calls = [], resolver = createMovieCollections({radarr: async path => {calls.push(path); return ok([collection()]);}});
  assert.equal((await resolver.resolve({tmdbId: 1, collectionId: 100})).id, 100);
  assert.deepEqual(calls, ['/api/v3/collection?tmdbId=100']);
  await assert.rejects(resolver.resolve({tmdbId: 99, collectionId: 100}), {code: 'COLLECTION_UNAVAILABLE'});
});

test('TMDB fills missing release dates without dropping Radarr exclusions or inventing dates', async () => {
  const resolver = createMovieCollections({radarr: async () => ok([collection({movies: [movie(1), movie(2, {isExcluded: true})]})]), tmdb: async path =>
    path === '/3/movie/1' ? {id: 1, belongs_to_collection: {id: 100}} : {id: 100, name: 'Fixture collection', parts: [{id: 1, title: 'First', release_date: '2020-01-01'}, {id: 2, title: 'Second', release_date: ''}]}});
  const result = await resolver.resolve({tmdbId: 1, collectionId: 100});
  assert.equal(result.movies[0].releaseDate, '2020-01-01');
  assert.equal(result.movies[1].releaseDate, null);
  assert.equal(result.movies[1].year, null);
  assert.equal(result.movies[1].excluded, true);
  const offline = createMovieCollections({radarr: async () => ok([collection()]), tmdb: async () => {throw new Error('offline');}});
  assert.equal((await offline.resolve({tmdbId: 1, collectionId: 100})).movies[0].releaseDate, null);
});

test('conflicting authoritative collection identities stop instead of expanding a different franchise', async () => {
  const resolver = createMovieCollections({radarr: async () => ok([collection()]), tmdb: async path =>
    path === '/3/movie/1' ? {id: 1, belongs_to_collection: {id: 200}} : {id: 200, name: 'Other collection', parts: [{id: 1, title: 'First'}]}});
  await assert.rejects(resolver.resolve({tmdbId: 1, collectionId: 100}), {code: 'COLLECTION_UNAVAILABLE'});
});

test('missing Radarr collection metadata falls back to exact TMDB movie and collection IDs', async () => {
  const calls = [], resolver = createMovieCollections({radarr: async () => ok([movie(1)]), tmdb: async path => {
    calls.push(path);
    return path === '/3/movie/1' ? {id: 1, belongs_to_collection: {id: 100}} : {id: 100, name: 'Catalog collection', parts: [{id: 1, title: 'First', release_date: '2020-01-02'}, {id: 2, title: 'Future', release_date: '2099-01-02'}]};
  }});
  const result = await resolver.resolve({tmdbId: 1});
  assert.equal(result.source, 'tmdb');
  assert.deepEqual(calls, ['/3/movie/1', '/3/collection/100']);
  assert.equal(result.movies[0].year, 2020);
  assert.equal(result.movies[1].releaseDate, '2099-01-02');
});

test('a verified standalone movie returns null while incomplete metadata fails closed', async () => {
  const standalone = createMovieCollections({radarr: async () => ok([movie(1, {collection: null})])});
  assert.equal(await standalone.resolve({tmdbId: 1}), null);
  assert.equal(await createMovieCollections({tmdb: async () => ({id: 1, belongs_to_collection: null})}).resolve({tmdbId: 1}), null);
  await assert.rejects(createMovieCollections({radarr: async () => ok([movie(1)])}).resolve({tmdbId: 1}), {code: 'COLLECTION_UNAVAILABLE'});
});

test('wrong TMDB IDs, malformed members and unrelated collection guesses never become partial lists', async () => {
  for (const response of [
    {id: 999, name: 'Wrong ID', parts: [{id: 1, title: 'First'}]},
    {id: 100, name: 'Wrong members', parts: [{id: 2, title: 'Other'}]},
    {id: 100, name: 'Incomplete', parts: [{id: 1, title: 'First'}, {title: 'Missing ID'}]},
    {id: 100, name: 'Ambiguous', parts: [{id: 1, title: 'First'}, {id: 1, title: 'Different'}]},
    {id: 100, name: 'Oversized', parts: Array.from({length: 101}, (_, i) => ({id: i + 1, title: 'Movie'}))},
  ]) {
    const resolver = createMovieCollections({tmdb: async path => path === '/3/movie/1' ? {id: 1, belongs_to_collection: {id: 100}} : response});
    await assert.rejects(resolver.resolve({tmdbId: 1}), {code: 'COLLECTION_UNAVAILABLE'});
  }
  await assert.rejects(createMovieCollections({tmdb: async () => ({id: 2, belongs_to_collection: null})}).resolve({tmdbId: 1}), {code: 'COLLECTION_UNAVAILABLE'});
});

test('identical member duplicates collapse by TMDB ID without fuzzy title matching', async () => {
  const resolver = createMovieCollections({radarr: async () => ok([collection({movies: [movie(1), movie(1), movie(2, {title: 'Fixture movie 1'})]})])});
  const result = await resolver.resolve({tmdbId: 1, collectionId: 100});
  assert.deepEqual(result.movies.map(row => row.tmdbId), [1, 2]);
});

test('successes are cached and coalesced, refresh rechecks, and callers cannot mutate cached scope', async () => {
  let calls = 0, clock = 1000;
  const resolver = createMovieCollections({now: () => clock, radarr: async () => {calls++; return ok([collection()]);}});
  const [first, second] = await Promise.all([resolver.resolve({tmdbId: 1, collectionId: 100}), resolver.resolve({tmdbId: 1, collectionId: 100})]);
  assert.equal(calls, 1);
  first.movies.pop();
  assert.equal(second.movies.length, 2);
  assert.equal((await resolver.resolve({tmdbId: 1, collectionId: 100})).movies.length, 2);
  assert.equal(calls, 1);
  await resolver.resolve({tmdbId: 1, collectionId: 100, refresh: true});
  assert.equal(calls, 2);
  clock += 15 * 60 * 1000;
  await resolver.resolve({tmdbId: 1, collectionId: 100});
  assert.equal(calls, 3);
});

test('provider failures are not cached and never expose provider errors or credentials', async () => {
  let count = 0;
  const resolver = createMovieCollections({radarr: async () => {count++; throw new Error('private-auth-material');}, tmdb: async () => {throw new Error('private-provider-response');}});
  for (let i = 0; i < 2; i++) await assert.rejects(resolver.resolve({tmdbId: 1}), error => error.code === 'COLLECTION_UNAVAILABLE' && !/private-/.test(error.message));
  assert.equal(count, 2);
});

test('confirmation refresh reaches both TMDB membership endpoints', async () => {
  const calls = [];
  let added = false;
  const resolver = createMovieCollections({tmdb: async (path, options) => {
    calls.push({path, refresh: options.refresh});
    return path === '/3/movie/1' ? {id: 1, belongs_to_collection: {id: 100}} : {id: 100, name: 'Fixture collection', parts: [{id: 1, title: 'First'}, ...(added ? [{id: 2, title: 'Second'}] : [])]};
  }});
  assert.equal((await resolver.resolve({tmdbId: 1})).movies.length, 1);
  added = true;
  assert.equal((await resolver.resolve({tmdbId: 1})).movies.length, 1);
  assert.equal((await resolver.resolve({tmdbId: 1, refresh: true})).movies.length, 2);
  assert.deepEqual(calls.map(call => call.refresh), [false, false, true, true]);
});

test('invalid IDs never reach an upstream', async () => {
  const resolver = createMovieCollections({radarr: async () => assert.fail('Unexpected upstream access')});
  for (const input of [{tmdbId: '../1'}, {tmdbId: 0}, {tmdbId: 1, collectionId: '1?query'}, {tmdbId: Number.MAX_SAFE_INTEGER + 1}]) {
    await assert.rejects(resolver.resolve(input), {code: 'COLLECTION_INVALID'});
  }
});
