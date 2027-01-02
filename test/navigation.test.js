const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const loadFrontend = require('./fixtures/frontend');

function fixture(hash) {
  const elements = new Map(),
    requests = [],
    timers = [];
  const element = (selector) => {
    if (!elements.has(selector))
      elements.set(selector, {
        innerHTML: '',
        textContent: '',
        dataset: {},
        getAttribute() {},
        setAttribute() {},
        insertAdjacentHTML() {},
        classList: { add() {}, remove() {}, toggle() {} },
      });
    return elements.get(selector);
  };
  const context = vm.createContext({
    URLSearchParams,
    location: { hash },
    window: {},
    document: { querySelector: element, querySelectorAll: () => [] },
    clearTimeout() {},
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
    },
    fetch: (url) =>
      new Promise((resolve, reject) => {
        requests.push({ url, reject, respond: (data) => resolve({ ok: true, json: async () => data }) });
      }),
  });
  const run = (code) => vm.runInContext(code, context);
  loadFrontend(context);
  run(
    "bootstrap = {ownerAuthenticated:true, authenticated:true, adminConfigured:true, setupMode:'existing'}",
  );
  function navigate(hash) {
    context.location.hash = hash;
    elements.clear();
    return run('route()');
  }
  return { run, element, navigate, requests, timers };
}

for (const [route, target] of [
  ['logs', '#log-list'],
  ['activity', '#activity-list'],
  ['status', '#status-cards'],
]) {
  test(`late ${route} success and failure leave a later visit alone`, async () => {
    for (const fail of [false, true]) {
      const hash = '#/' + route;
      const app = fixture(hash);
      const first = app.run('route()');
      const requests = app.requests.splice(0);
      await app.navigate('#/help');
      const second = app.navigate(hash);
      const response = {
        services: [],
        memory: {},
        state: {},
        disk: {},
        events: [{ title: 'New', event: 'Imported' }],
      };
      for (const request of app.requests) request.respond(response);
      await second;
      app.element(target).innerHTML = 'New visit';
      for (const request of requests) {
        if (fail) request.reject(new Error('stale error'));
        else request.respond(response);
      }
      await first;
      assert.equal(app.element(target).innerHTML, 'New visit');
    }
  });
}

test('a download action cannot refresh over Help after a response or timer delay', async () => {
  for (const navigateFirst of [false, true]) {
    const app = fixture('#/downloads');
    const action = app.run("directDownloadAction('fixture','recheck')");
    if (navigateFirst) await app.navigate('#/help');
    app.requests.shift().respond({ message: 'Success' });
    await action;
    if (!navigateFirst) await app.navigate('#/help');
    for (const timer of app.timers.filter((t) => t.delay === 600)) timer.callback();
    assert.match(app.element('#page').innerHTML, /Using Provisionarr/);
    assert.equal(app.requests.length, 0);
  }
});

test('inventory cannot replace the setup mode picker, including on failure', async () => {
  for (const fail of [false, true]) {
    const app = fixture('#/guided-setup');
    const first = app.run('route()');
    app.element('#guided-change-mode').onclick();
    const request = app.requests.shift();
    if (fail) request.reject(new Error('stale inventory failure'));
    else request.respond({ services: [] });
    await first;
    assert.match(app.element('#orchestration-content').innerHTML, /data-setup-mode/);
    assert.equal(app.requests.length, 0);
  }
});

test('a late setup mode save cannot navigate away from Help', async () => {
  const app = fixture('#/guided-setup');
  const saving = app.run("saveGuidedSetupMode('managed')");
  await app.navigate('#/help');
  app.requests.shift().respond({ mode: 'managed' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(app.element('#page').innerHTML, /Using Provisionarr/);
  await saving;
});

test('request and download progress bars expose a name and bounded percentage', async () => {
  for (const [route, target, key] of [
    ['requests', '#request-list', 'requests'],
    ['downloads', '#download-list', 'rows'],
  ]) {
    const app = fixture('#/' + route);
    const rendering = app.run('route()');
    app.requests.shift().respond({ [key]: [{ title: 'Show <1>', progress: 42 }] });
    await rendering;
    const html = app.element(target).innerHTML;
    assert.match(html, /role="progressbar"/);
    assert.match(html, /aria-label="[^"]*Show &lt;1&gt;"/);
    assert.match(html, /aria-valuenow="42"/);
    assert.match(html, /aria-valuemin="0"/);
    assert.match(html, /aria-valuemax="100"/);
  }
});

test('Back to an unfiltered Home URL restores movies after browsing series', async () => {
  const app = fixture('#/home?type=series&region=US');
  const first = app.run('route()');
  for (const request of app.requests.splice(0)) request.respond({});
  await first;
  const back = app.navigate('#/home');
  assert.ok(app.requests.some((request) => request.url === '/api/discover?type=movie&region=US'));
  for (const request of app.requests) request.respond({});
  await back;
});
