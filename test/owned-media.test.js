const test = require('node:test');
const assert = require('node:assert/strict');
const {mediaIdentities, createOwnedMatcher} = require('../lib/owned-media');

test('owned matching retains all provider IDs and keeps movie and TV namespaces separate', () => {
  const owned = createOwnedMatcher([{kind: 'series', title: 'Example', year: 2024, tmdbId: '20', tvdbId: 30, imdbId: 'TT1234567'}]);
  assert.deepEqual([...mediaIdentities({kind: 'series', tmdbId: 20, tvdbId: 30, imdbId: 'TT1234567'})], ['series:tmdb:20', 'series:tvdb:30', 'series:imdb:tt1234567']);
  assert.equal(owned({kind: 'series', tmdbId: 20, title: 'Different localized title'}), true);
  assert.equal(owned({kind: 'series', tvdbId: 30}), true);
  assert.equal(owned({kind: 'series', imdbId: 'tt1234567'}), true);
  assert.equal(owned({kind: 'movie', tmdbId: 20, title: 'Example', year: 2024}), false);
  assert.equal(owned({kind: 'series', arrId: 20}), false);
});

test('title fallback is exact by type and year and does not override conflicting IDs', () => {
  const owned = createOwnedMatcher([{kind: 'movie', title: 'Example: The Return', year: 1990, tmdbId: 10}, {kind: 'series', title: 'No identifiers', year: 2020}]);
  assert.equal(owned({kind: 'movie', title: ' EXAMPLE - the return ', year: 1990}), true);
  assert.equal(owned({kind: 'movie', title: 'Example: The Return', year: 2024}), false);
  assert.equal(owned({kind: 'movie', title: 'Example: The Return'}), false);
  assert.equal(owned({kind: 'movie', title: 'Example', year: 1990}), false);
  assert.equal(owned({kind: 'movie', title: 'Example: The Return', year: 1990, tmdbId: 99}), false);
  assert.equal(owned({kind: 'series', title: 'No identifiers', year: 2020, tvdbId: 40}), true);
  assert.equal(owned({kind: 'movie', title: 'No identifiers', year: 2020}), false);
});

test('additional upstream identities exclude known items without treating internal IDs as provider IDs', () => {
  const owned = createOwnedMatcher([{kind: 'movie', id: '20', embyId: '20'}], ['movie:tmdb:10', 'movie:arr:30']);
  assert.equal(owned({kind: 'movie', tmdbId: 10}), true);
  assert.equal(owned({kind: 'movie', tmdbId: 20}), false);
  assert.equal(owned({kind: 'series', tmdbId: 10}), false);
  assert.equal(owned({kind: 'movie', identity: 'movie:arr:30'}), true);
  assert.equal(owned({kind: 'movie', tmdbId: 30}), false);
});
