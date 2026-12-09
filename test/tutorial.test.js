const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture() {
  const nodes = new Map(), observers = [], events = new Map();
  function element(id) {
    const classes = new Set(), listeners = new Map();
    const node = {id, hidden: false, disabled: false, textContent: '', value: '', open: false,
      classList: {add: value => classes.add(value), remove: value => classes.delete(value), toggle: (value, active) => active ? classes.add(value) : classes.delete(value), contains: value => classes.has(value)},
      setAttribute() {}, scrollIntoView() {}, focus() { focused = node; },
      addEventListener: (name, fn) => listeners.set(name, fn),
      emit: (name, event = {}) => listeners.get(name)?.({preventDefault() {}, ...event}),
      append(child) { child.parentElement = node; },
      close() { node.open = false; listeners.get('close')?.(); }
    };
    nodes.set(`#${id}`, node);
    return node;
  }
  let focused;
  ['tutorial-start', 'global-search', 'global-query', 'search-tools', 'confirm-dialog', 'confirm-body', 'page', 'tutorial-instruction', 'tutorial-progress', 'tutorial-exit', 'tutorial-back', 'tutorial-next', 'tutorial-more'].forEach(element);
  const body = element('body');
  const document = {body, querySelector: selector => nodes.get(selector) || null, createElement: () => element('request-tutorial'), addEventListener: (name, fn) => events.set(name, fn)};
  const location = {hash: '#/home'};
  const windowEvents = new Map();
  const window = {addEventListener: (name, fn) => windowEvents.set(name, fn)};
  const context = vm.createContext({document, window, location, URLSearchParams, MutationObserver: class {constructor(fn) {observers.push(fn);} observe() {}}, fetch: () => {throw new Error('Tutorial must never send requests');}});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/tutorial.js'), 'utf8'), context);
  const api = window.ProvisionarrTutorial;
  return {api, nodes, element, location, body, get focus() {return focused;}, flush() {observers.forEach(fn => fn());}, change(hash) {location.hash = hash; windowEvents.get('hashchange')();}, click(id) {nodes.get(`#${id}`).onclick();}, message() {return nodes.get('#tutorial-instruction').textContent;}, step() {return nodes.get('#tutorial-progress').textContent;}};
}

function signedIn() {
  const app = fixture(); app.api.syncUser({id: 'regular', role: 'user'}); app.click('tutorial-start'); return app;
}
function results(app) {
  app.nodes.get('#global-query').value = 'A movie & a show';
  app.nodes.get('#global-search').emit('submit');
  app.nodes.set('#search-categories .poster', app.element('result'));
  app.flush();
}
function title(app, label = 'Request download') {
  results(app);
  app.nodes.set('.title-page', app.element('title'));
  app.nodes.set('.title-synopsis', app.element('synopsis'));
  app.element('request-now').textContent = label;
  app.change('#/title/movie/tmdb/123');
}

test('only ordinary authenticated users can launch help; search stays available to owners', () => {
  const app = fixture();
  for (const user of [null, {id: 'owner', role: 'owner'}]) {
    app.api.syncUser(user); app.click('tutorial-start');
    assert.equal(app.nodes.get('#tutorial-start').hidden, true);
    assert.equal(app.nodes.get('#request-tutorial').hidden, true);
    assert.equal(app.nodes.get('#search-tools').hidden, !user);
  }
  app.api.syncUser({id: 'regular', role: 'user'}); app.click('tutorial-start');
  assert.equal(app.nodes.get('#request-tutorial').hidden, false);
  assert.equal(app.focus.id, 'global-query');
});

test('global search safely encodes mixed queries and does not submit a download', () => {
  const app = signedIn(); results(app);
  assert.equal(app.location.hash, '#/search?query=A+movie+%26+a+show');
  assert.equal(app.step(), 'Step 2 of 6');
  assert.equal(app.nodes.get('#tutorial-next').disabled, true);
});

test('guide waits for real title selection and confirmation; Next cannot send a request', () => {
  const app = signedIn();
  assert.equal(app.nodes.get('#tutorial-next').disabled, true);
  title(app);
  assert.equal(app.step(), 'Step 3 of 6');
  app.click('tutorial-next');
  assert.equal(app.step(), 'Step 4 of 6');
  assert.equal(app.nodes.get('#tutorial-next').disabled, true);
  app.element('confirm-action'); app.nodes.get('#confirm-dialog').open = true; app.flush();
  assert.equal(app.step(), 'Step 5 of 6');
  assert.equal(app.nodes.get('#request-tutorial').parentElement.id, 'confirm-dialog');
  app.click('tutorial-next');
  assert.equal(app.step(), 'Step 5 of 6');
  app.nodes.get('#confirm-dialog').close(); app.api.requested();
  assert.equal(app.step(), 'Step 6 of 6');
  assert.equal(app.nodes.get('#request-tutorial').parentElement, app.body);
  app.click('tutorial-next');
  assert.equal(app.nodes.get('#request-tutorial').hidden, true);
});

test('TV instructions explain all seasons and individual seasons', () => {
  const app = signedIn(); title(app, 'Request all seasons'); app.click('tutorial-next');
  assert.match(app.message(), /all seasons/);
  assert.match(app.message(), /single season/);
});

test('empty results, unavailable titles, and failed requests never claim success', () => {
  const app = signedIn(); app.nodes.get('#global-query').value = 'Missing'; app.nodes.get('#global-search').emit('submit');
  app.nodes.set('#search-categories .search-empty', app.element('empty')); app.flush();
  assert.match(app.message(), /No match found/);
  title(app); app.nodes.delete('#request-now'); app.click('tutorial-next');
  assert.match(app.message(), /cannot be requested/);
  app.api.failed(); assert.match(app.message(), /did not work/);
  assert.notEqual(app.step(), 'Step 6 of 6');
});

test('Back cancels confirmation without submitting and keeps guidance usable', () => {
  const app = signedIn(); title(app); app.click('tutorial-next');
  app.element('confirm-action'); app.nodes.get('#confirm-dialog').open = true; app.flush();
  app.click('tutorial-back');
  assert.equal(app.nodes.get('#confirm-dialog').open, false);
  assert.equal(app.step(), 'Step 4 of 6');
  app.click('tutorial-back'); assert.equal(app.step(), 'Step 3 of 6');
  app.click('tutorial-back'); assert.equal(app.step(), 'Step 1 of 6');
});

test('session loss ends the walkthrough and clears the previous search', () => {
  const app = signedIn(); results(app); app.api.syncUser(null);
  assert.equal(app.nodes.get('#request-tutorial').hidden, true);
  assert.equal(app.nodes.get('#tutorial-start').hidden, true);
  assert.equal(app.nodes.get('#global-query').value, '');
  assert.equal(app.body.classList.contains('tutorial-active'), false);
});

test('starting help while viewing an existing title begins at search', () => {
  const app = signedIn(); title(app); app.click('tutorial-exit'); app.click('tutorial-start');
  assert.equal(app.step(), 'Step 1 of 6');
});
