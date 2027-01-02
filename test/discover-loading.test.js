const test = require('node:test');
const assert = require('node:assert/strict');
const loadFrontend = require('./fixtures/frontend');
const vm = require('node:vm');

function fixture() {
  const elements = new Map();
  const pending = new Map();
  const context = vm.createContext({
    URLSearchParams, encodeURIComponent, Date,
    location: { hash: '#/home' }, document: {
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, { setAttribute() {} });
        return elements.get(selector);
      },
      querySelectorAll: () => []
    },
    fetch: url => new Promise((resolve, reject) => pending.set(url, { resolve: data => resolve({ok:true, json:async()=>data}), reject }))
  });
  loadFrontend(context);
  return { context, elements, pending };
}

test('catalog renders while discovery filters are still pending', async () => {
  const app = fixture();
  const rendering = vm.runInContext('renderHome()', app.context);
  assert.equal(app.pending.size, 2);
  app.pending.get('/api/discover?type=movie&region=US').resolve({ movies: { message: 'Ready titles' }, libraryChecked: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('#discover-catalog').innerHTML, /Ready titles/);
  assert.equal(app.elements.get('#discover-refresh').disabled, false);
  app.pending.get('/api/discover/options?type=movie&region=US').reject(new Error('Filters unavailable'));
  await rendering;
  assert.match(app.elements.get('#discover-catalog').innerHTML, /Ready titles/);
});

test('late filter and catalog responses do not overwrite a different page', async () => {
  const app = fixture();
  const rendering = vm.runInContext('renderHome()', app.context);
  vm.runInContext('routeGeneration += 1', app.context);
  app.elements.get('#page').innerHTML = 'Next page';
  app.pending.get('/api/discover/options?type=movie&region=US').resolve({ configured: false });
  app.pending.get('/api/discover?type=movie&region=US').resolve({ movies: { message: 'Old titles' } });
  await rendering;
  assert.equal(app.elements.get('#page').innerHTML, 'Next page');
  assert.doesNotMatch(app.elements.get('#discover-catalog')?.innerHTML || '', /Old titles/);
});
