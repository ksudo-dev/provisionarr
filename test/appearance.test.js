const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function appearance() {
  const values = new Map();
  const root = {dataset: {}};
  const context = vm.createContext({
    JSON, Map, Object, String, document: {documentElement: root, querySelector: () => null},
    window: {localStorage: {getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value)}}
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/appearance.js'), 'utf8'), context);
  return {context, root, values};
}

test('appearance exposes exactly ten palettes and persists account preferences through the API', async () => {
  const app = appearance();
  assert.equal(app.context.window.ProvisionarrAppearance.PALETTES.length, 10);
  assert.equal(new Set(app.context.window.ProvisionarrAppearance.PALETTES.map(palette => palette.id)).size, 10);
  const calls = [];
  app.context.window.ProvisionarrAppearance.syncUser({id: 'user-1', preferences: {appearance: {theme: 'arctic'}}}, (path, options) => { calls.push({path, options}); return Promise.resolve({ok: true}); });
  await app.context.window.ProvisionarrAppearance.save({density: 'compact', sidebar: 'compact', poster: 'large'});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/account/appearance');
  assert.deepEqual(JSON.parse(calls[0].options.body), {theme: 'arctic', density: 'compact', sidebar: 'compact', poster: 'large'});
  assert.deepEqual(app.root.dataset, {theme: 'arctic', density: 'compact', sidebar: 'compact', poster: 'large'});
});

test('invalid account appearance values safely return to defaults', () => {
  const app = appearance();
  app.context.window.ProvisionarrAppearance.syncUser({id: 'user-2', preferences: {appearance: {theme: 'not-a-palette', density: 'wide', sidebar: 'hidden', poster: 'giant'}}});
  assert.equal(JSON.stringify(app.context.window.ProvisionarrAppearance.read()), JSON.stringify({theme: 'graphite', density: 'comfortable', sidebar: 'expanded', poster: 'balanced'}));
});

test('signing out clears the prior user appearance instead of leaking it to anonymous users', () => {
  const app = appearance();
  app.context.window.ProvisionarrAppearance.syncUser({id: 'user-3', preferences: {appearance: {theme: 'rosewood', sidebar: 'compact'}}});
  app.context.window.ProvisionarrAppearance.syncUser(null);
  assert.equal(JSON.stringify(app.context.window.ProvisionarrAppearance.read()), JSON.stringify({theme: 'graphite', density: 'comfortable', sidebar: 'expanded', poster: 'balanced'}));
});

test('account mount exposes the same four appearance controls for ordinary users', () => {
  const app = appearance();
  let mounted = false;
  let markup = '';
  const controls = new Map();
  const panel = {dataset: {}, querySelector: selector => {
    if (!controls.has(selector)) controls.set(selector, {value: selector.includes('theme') ? 'graphite' : selector.includes('density') ? 'comfortable' : selector.includes('sidebar') ? 'expanded' : 'balanced', addEventListener(){}});
    return controls.get(selector);
  }};
  const host = {
    querySelector: selector => selector === '#account-appearance-settings' ? (mounted ? panel : null) : null,
    insertAdjacentHTML: (position, value) => { assert.equal(position, 'beforeend'); markup = value; mounted = true; }
  };
  app.context.window.ProvisionarrAppearance.mountAccount(host);
  assert.match(markup, /id="account-appearance-settings"/);
  assert.match(markup, /appearance-save-status/);
  assert.equal(controls.size, 4);
});

test('rapid account changes coalesce before the API and leave the latest selection authoritative', async () => {
  const app = appearance();
  const calls = [];
  app.context.window.ProvisionarrAppearance.syncUser({id: 'user-4'}, (path, options) => {
    calls.push({path, options});
    return Promise.resolve({ok: true});
  });
  const first = app.context.window.ProvisionarrAppearance.save({theme: 'indigo'});
  const latest = app.context.window.ProvisionarrAppearance.save({theme: 'emerald'});
  await latest;
  await first;
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].options.body).theme, 'emerald');
});
