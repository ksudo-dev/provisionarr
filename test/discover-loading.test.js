const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const elements = new Map();
  const pending = new Map();
  const context = vm.createContext({
    URLSearchParams, encodeURIComponent, Date,
    routeGeneration: 1, discoverLoad: 0, discoverQuery: '', location: {},
    $: selector => {
      if (!elements.has(selector)) elements.set(selector, { setAttribute() {} });
      return elements.get(selector);
    },
    esc: String, searchBox: () => '', bindSearch() {}, bindPosters() {}, bindShelfControls() {},
    discoverContent: catalog => catalog.message, discoveryAttribution: () => '',
    errorPanel: message => message,
    api: url => new Promise((resolve, reject) => pending.set(url, { resolve, reject }))
  });
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  vm.runInContext(source.slice(source.indexOf('async function renderHome('), source.indexOf('async function renderSearch(')), context);
  return { context, elements, pending };
}

test('catalog renders while discovery filters are still pending', async () => {
  const app = fixture();
  const rendering = app.context.renderHome();
  assert.equal(app.pending.size, 2);
  app.pending.get('/api/discover?type=movie&region=US').resolve({ movies: { message: 'Ready titles' }, libraryChecked: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('#discover-catalog').innerHTML, 'Ready titles');
  assert.equal(app.elements.get('#discover-refresh').disabled, false);
  app.pending.get('/api/discover/options?type=movie&region=US').reject(new Error('Filters unavailable'));
  await rendering;
  assert.equal(app.elements.get('#discover-catalog').innerHTML, 'Ready titles');
});

test('late filter and catalog responses do not overwrite a different page', async () => {
  const app = fixture();
  const rendering = app.context.renderHome();
  app.context.routeGeneration += 1;
  app.elements.get('#page').innerHTML = 'Next page';
  app.pending.get('/api/discover/options?type=movie&region=US').resolve({ configured: false });
  app.pending.get('/api/discover?type=movie&region=US').resolve({ movies: { message: 'Old titles' } });
  await rendering;
  assert.equal(app.elements.get('#page').innerHTML, 'Next page');
  assert.notEqual(app.elements.get('#discover-catalog')?.innerHTML, 'Old titles');
});
