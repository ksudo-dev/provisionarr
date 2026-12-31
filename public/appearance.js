(function appearanceModule(global) {
  const STORAGE_KEY = 'provisionarr-appearance';
  const DEFAULTS = Object.freeze({theme: 'graphite', density: 'comfortable', sidebar: 'expanded', poster: 'balanced'});
  const PALETTES = Object.freeze([
    {id: 'graphite', name: 'Graphite', swatch: '#ff665b'},
    {id: 'slate', name: 'Slate', swatch: '#70b8d8'},
    {id: 'indigo', name: 'Indigo', swatch: '#9b8cff'},
    {id: 'emerald', name: 'Emerald', swatch: '#57d39a'},
    {id: 'cobalt', name: 'Cobalt', swatch: '#6da7ff'},
    {id: 'aubergine', name: 'Aubergine', swatch: '#d292f5'},
    {id: 'copper', name: 'Copper', swatch: '#e5a06f'},
    {id: 'rosewood', name: 'Rosewood', swatch: '#f08492'},
    {id: 'arctic', name: 'Arctic', swatch: '#68d8d1'},
    {id: 'solarized', name: 'Solarized', swatch: '#b7c866'}
  ]);

  let activeUser = null;
  let accountApi = null;
  let currentSettings = {...DEFAULTS};
  let saveVersion = 0;
  let saveQueue = Promise.resolve();

  function valid(value, values, fallback) {
    return values.includes(value) ? value : fallback;
  }

  function normalize(settings = {}) {
    settings = settings && typeof settings === 'object' ? settings : {};
    return {
      theme: valid(settings.theme, PALETTES.map(palette => palette.id), DEFAULTS.theme),
      density: valid(settings.density, ['comfortable', 'compact'], DEFAULTS.density),
      sidebar: valid(settings.sidebar, ['expanded', 'compact'], DEFAULTS.sidebar),
      poster: valid(settings.poster, ['small', 'balanced', 'large'], DEFAULTS.poster)
    };
  }

  function read() {
    return {...currentSettings};
  }

  function apply(settings) {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.dataset.density = settings.density;
    root.dataset.sidebar = settings.sidebar;
    root.dataset.poster = settings.poster;
    const palette = PALETTES.find(item => item.id === settings.theme);
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor && palette) themeColor.content = palette.swatch;
  }

  function save(next) {
    const settings = normalize({...currentSettings, ...next});
    currentSettings = settings;
    apply(settings);
    if (activeUser && accountApi) {
      const version = ++saveVersion;
      const user = activeUser;
      const api = accountApi;
      saveQueue = saveQueue.catch(() => {}).then(async () => {
        if (version !== saveVersion || activeUser !== user || accountApi !== api) return settings;
        try {
          await api('/api/account/appearance', {method:'PUT', body:JSON.stringify(settings)});
          return settings;
        } catch (error) {
          if (version === saveVersion && activeUser === user) throw error;
          return settings;
        }
      });
      return saveQueue;
    }
    return settings;
  }

  function syncUser(user, api) {
    saveVersion += 1;
    activeUser = user?.id ? user : null;
    accountApi = activeUser && typeof api === 'function' ? api : null;
    currentSettings = normalize(activeUser?.preferences?.appearance);
    try { global.localStorage?.removeItem?.(STORAGE_KEY); } catch {}
    apply(currentSettings);
    return currentSettings;
  }

  function selectOptions(options, selected) {
    return options.map(option => `<option value="${option.id}" ${option.id === selected ? 'selected' : ''}>${option.name}</option>`).join('');
  }

  function controlsMarkup(prefix) {
    const ids = {theme: `${prefix}-theme`, density: `${prefix}-density`, sidebar: `${prefix}-sidebar`, poster: `${prefix}-poster`};
    const sectionId = `${prefix}-settings`;
    const settings = read();
    return `<section class="settings-group appearance-settings" id="${sectionId}"><h2>Appearance</h2><p class="settings-copy">These preferences follow your account across signed-in devices.</p><div class="appearance-form"><label>Color palette<select id="${ids.theme}">${selectOptions(PALETTES, settings.theme)}</select><span class="palette-list" aria-hidden="true">${PALETTES.map(palette => `<i style="--swatch:${palette.swatch}" title="${palette.name}"></i>`).join('')}</span></label><label>Layout density<select id="${ids.density}"><option value="comfortable" ${settings.density === 'comfortable' ? 'selected' : ''}>Comfortable</option><option value="compact" ${settings.density === 'compact' ? 'selected' : ''}>Compact</option></select></label><label>Sidebar layout<select id="${ids.sidebar}"><option value="expanded" ${settings.sidebar === 'expanded' ? 'selected' : ''}>Expanded labels</option><option value="compact" ${settings.sidebar === 'compact' ? 'selected' : ''}>Compact icons</option></select></label><label>Poster sizing<select id="${ids.poster}"><option value="small" ${settings.poster === 'small' ? 'selected' : ''}>Small</option><option value="balanced" ${settings.poster === 'balanced' ? 'selected' : ''}>Balanced</option><option value="large" ${settings.poster === 'large' ? 'selected' : ''}>Large</option></select></label></div><p class="appearance-save-status" role="status" aria-live="polite" hidden>Couldn’t save appearance. Try again.</p></section>`;
  }

  function bindControls(panel, prefix) {
    const value = name => panel.querySelector(`#${prefix}-${name}`).value;
    const update = () => {
      const result = save({theme: value('theme'), density: value('density'), sidebar: value('sidebar'), poster: value('poster')});
      const status = panel.querySelector('.appearance-save-status');
      if (status) status.hidden = true;
      if (result?.then) result.then(() => { if (status) status.hidden = true; }).catch(() => { if (status) status.hidden = false; panel.dataset.saveError = 'true'; });
    };
    ['theme', 'density', 'sidebar', 'poster'].forEach(name => panel.querySelector(`#${prefix}-${name}`).addEventListener('change', update));
  }

  function mountSettings() {
    const general = document.getElementById('general');
    if (!general || document.getElementById('appearance-settings')) return;
    general.insertAdjacentHTML('afterend', controlsMarkup('appearance'));
    bindControls(document.getElementById('appearance-settings'), 'appearance');
  }

  function mountAccount(container) {
    const host = container?.querySelector?.('.account-card') || container;
    if (!host || host.querySelector?.('#account-appearance-settings')) return;
    host.insertAdjacentHTML('beforeend', controlsMarkup('account-appearance'));
    bindControls(host.querySelector('#account-appearance-settings'), 'account-appearance');
  }

  function enhanceNav() {
    const links = document.querySelectorAll?.('#primary-nav a') || [];
    links.forEach(link => {
      const label = [...(link.childNodes || [])]
        .filter(node => node.nodeType === 3)
        .map(node => node.textContent.trim())
        .filter(Boolean)
        .join(' ');
      if (label) {
        link.setAttribute('aria-label', label);
        link.title = label;
      }
    });
  }

  enhanceNav();
  apply(DEFAULTS);
  global.ProvisionarrAppearance = Object.freeze({DEFAULTS, PALETTES, STORAGE_KEY, apply, enhanceNav, mountAccount, mountSettings, read, save, syncUser});
})(window);
