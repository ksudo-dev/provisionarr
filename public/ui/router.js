let routeGeneration = 0;
let routeTimer = null;

let shelfCleanup = () => {};

function viewGuard() {
  const generation = routeGeneration;
  const hash = location.hash;
  return () => generation === routeGeneration && location.hash === hash && !sessionRedirecting;
}

function beginView() {
  routeGeneration += 1;
  clearTimeout(routeTimer);
  return viewGuard();
}

function refreshAfter(current, render, delay) {
  if (!current()) return;
  clearTimeout(routeTimer);
  routeTimer = setTimeout(() => {
    if (current()) render();
  }, delay);
}

function setNavVisibility() {
  $('#sign-out').hidden = !bootstrap.authenticated;
  if (typeof window !== 'undefined')
    window.ProvisionarrTutorial?.syncUser(bootstrap.authenticated ? bootstrap.user : null);
  $$('[data-audience]').forEach((element) => {
    const visible =
      element.dataset.audience === 'all' ||
      bootstrap.ownerAuthenticated ||
      (!bootstrap.adminConfigured && element.dataset.route === 'settings');
    element.hidden = !visible;
  });
  const routeName = (location.hash.match(/^#\/([^?]+)/) || [, 'home'])[1];
  let current = routeName.startsWith('title/')
    ? safeBrowseHash(new URLSearchParams(location.hash.split('?')[1] || '').get('from'))
        .slice(2)
        .split('?')[0]
    : routeName;
  if (current.startsWith('discover/')) current = 'home';
  if (
    current === 'account' &&
    new URLSearchParams(location.hash.split('?')[1] || '').get('appearance') === '1'
  )
    current = 'appearance';
  $$('[data-route]').forEach((link) => {
    const selected = link.dataset.route === current;
    link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute?.('aria-current');
  });
  const active = $(`[data-route="${current}"]`),
    menu = $('#mobile-menu');
  if (menu && active) {
    const label = active.getAttribute?.('aria-label') || active.textContent.trim();
    menu.textContent = menu.getAttribute('aria-expanded') === 'true' ? 'Close' : 'Menu';
    menu.dataset.section = label;
    menu.setAttribute(
      'aria-label',
      `${menu.getAttribute('aria-expanded') === 'true' ? 'Close' : 'Open'} navigation menu; current section ${label}`,
    );
  }
}

function safeBrowseHash(value) {
  return typeof value === 'string' &&
    value.length <= 4096 &&
    /^#\/(?:home|search|library|discover\/(?:movie|series)\/(?:traktTrending|traktWatched|trending|newReleases|popular|topRated|inspired|catalog))(\?[^#]*)?$/.test(
      value,
    )
    ? value
    : '#/home';
}

function safeReturnHash(value) {
  return typeof value === 'string' &&
    value.length <= 8192 &&
    /^#\/(?:home|search|library|requests|notifications|help|admin|settings|guided-setup|downloads|activity|status|logs|title\/(?:movie|series)\/(?:tmdb|tvdb|emby|arr)\/[a-zA-Z0-9_-]+|discover\/(?:movie|series)\/(?:traktTrending|traktWatched|trending|newReleases|popular|topRated|inspired|catalog))(?:\?[^#]*)?$/.test(
      value,
    )
    ? value
    : '';
}

async function route() {
  beginView();
  shelfCleanup();
  $('#confirm-dialog')?.close?.();
  const legacy = location.hash.match(
    /^#(general|requests-settings|notifications-settings|users-settings|security-settings)$/,
  );
  if (legacy) {
    location.replace(`#\/settings?section=${legacy[1].replace('-settings', '')}`);
    return;
  }
  const raw = location.hash.replace(/^#\//, '') || 'home';
  const [name, queryString] = raw.split('?');
  setNavVisibility();
  if (!bootstrap.adminConfigured) return renderSetup();
  if (bootstrap.adminConfigured && !bootstrap.authenticated && name !== 'account') {
    const returnTo = safeReturnHash(location.hash);
    location.hash = returnTo ? `#/account?${new URLSearchParams({ returnTo })}` : '#/account';
    return renderAccount();
  }
  const params = new URLSearchParams(queryString || '');
  const titleRoute = name.match(/^title\/(movie|series)\/(tmdb|tvdb|emby|arr)\/([a-zA-Z0-9_-]+)$/);
  if (titleRoute) return renderTitle(titleRoute[1], titleRoute[2], titleRoute[3], params);
  const categoryRoute = name.match(
    /^discover\/(movie|series)\/(traktTrending|traktWatched|trending|newReleases|popular|topRated|inspired|catalog)$/,
  );
  if (categoryRoute) return renderDiscoverCategory(categoryRoute[1], categoryRoute[2], params);
  document.title = bootstrap.appName || 'Provisionarr';
  if (name === 'search') return renderSearch(params.get('query') || '', params);
  if (name === 'library') return renderLibrary(params);
  if (name === 'requests') return renderRequests();
  if (name === 'notifications') return renderNotifications();
  if (name === 'account') return renderAccount();
  if (name === 'help') return renderHelp();
  if (name === 'admin') return renderAdmin();
  if (name === 'guided-setup') return renderGuidedSetup();
  if (name === 'downloads') return renderDownloads();
  if (name === 'activity') return renderActivity();
  if (name === 'status') return renderStatus();
  if (name === 'logs') return renderLogs();
  if (name === 'settings')
    return bootstrap.adminConfigured
      ? renderSettings(params.get('section') || 'general', true)
      : renderSetup();
  return renderHome(params);
}
