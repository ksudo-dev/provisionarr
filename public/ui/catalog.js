let discoverQuery = '';

const {
  bindShelfControls,
  discoverShelf,
  renderDiscoverCategory,
  discoverFeature,
  discoverContent,
  renderHome,
  renderSearch,
  renderLibrary,
} = (() => {
  let discoverLoad = 0;

  function poster(item, className = '', options = {}) {
    const availability =
      item.availabilityLabel ||
      (item.availability === 'library_or_monitored'
        ? 'In library'
        : item.availability === 'can_request'
          ? 'Request'
          : 'View');
    const releaseLabel = item.releaseDate
      ? new Date(item.releaseDate).toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : item.year || 'Unknown release date';
    const rating =
      item.rating !== null &&
      item.rating !== undefined &&
      String(item.rating).trim() !== '' &&
      Number.isFinite(Number(item.rating))
        ? `Rating ${Number(item.rating).toFixed(1)}`
        : '';
    const metadata = options.libraryRating
      ? [releaseLabel, rating].filter(Boolean).join(' · ')
      : item.reason || releaseLabel;
    return `<button class="poster ${className}" type="button" data-item='${esc(JSON.stringify(item))}' aria-label="View ${esc(item.title)}">
      ${item.poster ? `<img src="${esc(item.poster)}" alt="${esc(item.title)} poster" loading="lazy">` : '<div class="poster-empty" aria-hidden="true">No artwork</div>'}
      <span class="poster-badge">${esc(availability)}</span>${item.fixture ? '<span class="poster-fixture">Synthetic fixture</span>' : ''}<div class="poster-copy"><h3>${esc(item.title)}</h3><p>${esc(metadata)}</p></div>
    </button>`;
  }

  function bindPosters() {
    $$('.poster').forEach((card) => {
      const open = () => openDetails(JSON.parse(card.dataset.item));
      card.onclick = open;
    });
  }

  function renderRail(items, className = '', options = {}) {
    return items?.length
      ? items.map((item) => poster(item, className, options)).join('')
      : '<div class="empty">Nothing here yet.</div>';
  }

  function mediaCategory(item) {
    const type = String(item?.mediaType || '').toLowerCase();
    if (type === 'movie' || item?.serviceId === 'radarr') return 'movie';
    if (['series', 'show', 'tv'].includes(type) || item?.serviceId === 'sonarr') return 'series';
    return '';
  }

  function splitMedia(items) {
    return (items || []).reduce(
      (groups, item) => {
        const category = mediaCategory(item);
        if (category) groups[category].push(item);
        return groups;
      },
      { movie: [], series: [] },
    );
  }

  function discoveryCategory(title, type, sources) {
    const rows = sources
      .map((source) => {
        const items = splitMedia(source.items)[type];
        if (!items.length) return '';
        return `<section class="media-category-row"><div class="section-title"><h3>${esc(source.label)}</h3><span class="section-icon">${esc(source.icon)}</span></div><div class="poster-rail">${renderRail(items)}</div></section>`;
      })
      .filter(Boolean)
      .join('');
    return `<section class="media-category"><div class="media-category-heading"><small>DISCOVER</small><h2>${esc(title)}</h2></div>${rows || '<div class="empty">Nothing here yet.</div>'}</section>`;
  }

  function discoveryState(title, type, catalog) {
    if (!catalog || catalog.status === 'unavailable') {
      return `<section class="media-category"><div class="media-category-heading"><small>DISCOVER</small><h2>${esc(title)}</h2></div><div class="catalog-state unavailable"><strong>${esc(title)} recommendations are unavailable.</strong><span>${esc(catalog?.message || 'Try again when the connected service is available.')}</span></div></section>`;
    }
    if (catalog.status === 'empty') {
      return `<section class="media-category"><div class="media-category-heading"><small>DISCOVER</small><h2>${esc(title)}</h2></div><div class="catalog-state"><strong>No new ${esc(title.toLowerCase())} right now.</strong><span>${esc(catalog.message || 'Everything matching this rail is already in your library or media plan.')}</span></div></section>`;
    }
    const rails = catalog.rails || {};
    if (catalog.generic) {
      return `<section class="media-category"><div class="media-category-heading"><small>DISCOVER</small><h2>${esc(title)}</h2></div><p class="catalog-attribution">${esc(catalog.attribution || 'Generic TV catalog data.')}</p>${discoveryCategory('Generic TV catalog', type, [{ label: 'Generic TV catalog', icon: '◎', items: rails.catalog || [] }])}</section>`;
    }
    return discoveryCategory(title, type, [
      { label: 'Inspired by your library', icon: '✦', items: rails.inspired || [] },
      { label: 'Trending now', icon: '↗', items: rails.trending || [] },
      { label: 'Popular', icon: '★', items: rails.popular || [] },
      { label: 'New releases', icon: '＋', items: rails.newReleases || [] },
    ]);
  }

  function searchCategory(title, items) {
    return `<section class="media-category search-category"><div class="media-category-heading"><h2>${esc(title)}</h2><span>${items.length} ${items.length === 1 ? 'match' : 'matches'}</span></div><div class="poster-grid">${renderRail(items)}</div></section>`;
  }

  function uniqueItems(items) {
    return [
      ...new Map(
        (items || [])
          .filter((item) => item && item.title)
          .map((item) => [`${item.serviceId || ''}-${item.arrId || item.id || item.title}`, item]),
      ).values(),
    ];
  }

  function normalizeTitle(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/&/g, 'and')
      .replace(/[^a-z0-9]+/g, '');
  }

  function searchIntent(raw) {
    const match = String(raw || '').match(/\bseason\s*(\d+)\b|\bs(\d+)\b/i);
    const season = match ? Number(match[1] || match[2]) : null;
    const title = String(raw || '')
      .replace(/\bseason\s*\d+\b|\bs\d+\b/gi, '')
      .replace(/\b(movie|movies|show|series|tv)\b/gi, '')
      .replace(/[?!.,]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return { title, season };
  }

  function searchQueries(intent) {
    return [intent.title].filter(Boolean);
  }

  function rankSearchResults(results, raw) {
    const intent = searchIntent(raw);
    const wanted = normalizeTitle(intent.title);
    if (!wanted) return [];
    const tokens = intent.title.toLowerCase().split(/\s+/).filter(Boolean);
    const ranked = (results || [])
      .map((item) => {
        const title = normalizeTitle(item.title);
        const rawTitle = String(item.title || '').toLowerCase();
        let score = 0;
        if (title === wanted) score += 100;
        if (title.includes(wanted) || wanted.includes(title)) score += 60;
        if (tokens.every((token) => rawTitle.includes(token))) score += 35;
        score += tokens.filter((token) => rawTitle.includes(token)).length * 8;
        if (item.serviceId === 'sonarr' && intent.season) score += 5;
        return { ...item, searchScore: score, exactTitle: title === wanted, requestedSeason: intent.season };
      })
      .filter((item) => item.searchScore >= Math.max(18, tokens.length * 8))
      .sort((a, b) => b.searchScore - a.searchScore);
    return ranked;
  }

  function catalogControls({ type = 'movie', upcoming = false, library = false, sort = 'title' } = {}) {
    const contexts = library
      ? `<option value="movie" ${type === 'movie' ? 'selected' : ''}>Movies</option><option value="series" ${type === 'series' ? 'selected' : ''}>TV</option>`
      : `<option value="all" ${type === 'all' ? 'selected' : ''}>Movies &amp; TV</option><option value="movie" ${type === 'movie' ? 'selected' : ''}>Movies</option><option value="series" ${type === 'series' ? 'selected' : ''}>TV</option><option value="library">Library</option>`;
    return `<div class="catalog-controls"><label>Browse<select id="catalog-context">${contexts}</select></label>${library ? `<label>Sort<select id="catalog-sort"><option value="title" ${sort === 'title' ? 'selected' : ''}>Title</option><option value="dateAdded" ${sort === 'dateAdded' ? 'selected' : ''}>Date added</option><option value="releaseYear" ${sort === 'releaseYear' ? 'selected' : ''}>Release year</option><option value="rating" ${sort === 'rating' ? 'selected' : ''}>Rating</option></select></label>` : `<label class="catalog-upcoming"><input id="catalog-upcoming" type="checkbox" ${upcoming ? 'checked' : ''}> Include upcoming</label>`}</div>`;
  }
  function bindCatalogControls({
    type = 'movie',
    upcoming = false,
    library = false,
    sort = 'title',
    query = '',
    discover = false,
  } = {}) {
    const context = $('#catalog-context');
    if (!context) return;
    const navigate = () => {
      const selected = context.value;
      if (library) {
        location.hash = `#/library?type=${encodeURIComponent(['movie', 'series'].includes(selected) ? selected : type)}&sort=${encodeURIComponent($('#catalog-sort')?.value || sort)}`;
        return;
      }
      if (selected === 'library') {
        location.hash = `#/library?type=${encodeURIComponent(type)}&sort=${encodeURIComponent($('#catalog-sort')?.value || sort)}`;
        return;
      }
      if (discover) {
        location.hash = `#/home?type=${encodeURIComponent(selected)}${$('#catalog-upcoming')?.checked ? '&upcoming=1' : ''}`;
        return;
      }
      const params = new URLSearchParams();
      if (query) params.set('query', query);
      params.set('type', selected);
      if ($('#catalog-upcoming')?.checked) params.set('upcoming', '1');
      location.hash = `#/search?${params}`;
    };
    context.onchange = navigate;
    $('#catalog-sort')?.addEventListener('change', navigate);
    $('#catalog-upcoming')?.addEventListener('change', navigate);
  }
  function searchBox(context = {}) {
    return `<div class="searchbox"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m21 21-4.3-4.3m2.3-5.2a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z"/></svg><label class="sr-only" for="query">Search movies and shows</label><input id="query" type="search" placeholder="Search movies and shows" autocomplete="off" maxlength="200"><button id="go" type="button">Search</button></div>`;
  }

  function bindSearch(context = {}) {
    const go = () => {
      const query = $('#query').value.trim();
      if (query) {
        const params = new URLSearchParams({ query });
        if (context.type) params.set('type', context.type);
        if (context.upcoming) params.set('upcoming', '1');
        location.hash = `#/search?${params}`;
      }
    };
    $('#go').onclick = go;
    $('#query').onkeydown = (event) => {
      if (event.key === 'Enter') go();
    };
  }

  const discoverCategoryNames = {
    traktTrending: 'Trending on Trakt · Last 24 hours',
    traktWatched: 'Most watched on Trakt · This week',
    trending: 'Trending this week',
    newReleases: 'New releases',
    popular: 'Popular',
    topRated: 'Top rated',
    inspired: 'Inspired by your library',
    catalog: 'Generic TV catalog',
  };

  function categoryFilters(params) {
    const result = new URLSearchParams();
    ['region', 'provider', 'genre'].forEach((key) => {
      if (params.get(key)) result.set(key, params.get(key));
    });
    if (params.get('upcoming') === '1') result.set('upcoming', '1');
    return result;
  }

  function categoryHash(type, category, params = new URLSearchParams(discoverQuery), page = 1) {
    const query = categoryFilters(params);
    if (page > 1) query.set('page', String(page));
    return `#/discover/${type}/${category}${query.size ? `?${query}` : ''}`;
  }

  function discoverShelf(key, title, items, type, params = new URLSearchParams(discoverQuery)) {
    const rows = splitMedia(items)[type];
    if (!rows.length) return '';
    const href = categoryHash(type, key, params);
    return `<section class="discover-shelf" aria-labelledby="shelf-${key}-title"><header><h2 id="shelf-${key}-title"><a href="${esc(href)}">${esc(title)} <span aria-hidden="true">›</span></a></h2><div class="discover-shelf-controls"><button type="button" data-scroll-shelf="${key}" data-direction="-1" aria-label="Previous ${esc(title)} titles" aria-controls="shelf-${key}" disabled>‹</button><button type="button" data-scroll-shelf="${key}" data-direction="1" aria-label="Next ${esc(title)} titles" aria-controls="shelf-${key}" disabled>›</button></div></header><div class="discover-poster-rail" id="shelf-${key}" tabindex="0" aria-label="${esc(title)} titles">${renderRail(rows, 'discover-poster')}<a class="discover-view-all" href="${esc(href)}" aria-label="View all ${esc(title)} titles"><span aria-hidden="true">→</span><strong>View all</strong><small>${esc(title)}</small></a></div></section>`;
  }

  function bindShelfControls() {
    shelfCleanup();
    const cleanups = [];
    $$('.discover-poster-rail').forEach((shelf) => {
      const buttons = $$(`[aria-controls="${shelf.id}"][data-scroll-shelf]`);
      const maximum = () => Math.max(0, shelf.scrollWidth - shelf.clientWidth);
      const update = () => {
        const max = maximum(),
          left = Math.max(0, Math.min(max, shelf.scrollLeft));
        buttons.forEach((button) => {
          button.disabled = max <= 2 || (Number(button.dataset.direction) < 0 ? left <= 2 : left >= max - 2);
        });
      };
      const move = (direction) => {
        const max = maximum(),
          left = Math.max(0, Math.min(max, shelf.scrollLeft));
        const edge = shelf.getBoundingClientRect().left;
        const positions = [...shelf.children].map((child) =>
          Math.max(0, child.getBoundingClientRect().left - edge + shelf.scrollLeft),
        );
        const wanted = left + direction * Math.max(1, shelf.clientWidth * 0.8);
        const target =
          direction > 0
            ? (positions.find((position) => position >= wanted) ?? max)
            : (positions.filter((position) => position <= wanted).pop() ?? 0);
        shelf.scrollLeft = Math.max(0, Math.min(max, target));
        update();
      };
      buttons.forEach((button) => {
        button.onclick = () => move(Number(button.dataset.direction));
      });
      shelf.addEventListener('scroll', update, { passive: true });
      const wheel = (event) => {
        if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        const scale = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? shelf.clientWidth : 1;
        const delta = event.deltaY * scale,
          max = maximum(),
          left = Math.max(0, Math.min(max, shelf.scrollLeft));
        const target = Math.max(0, Math.min(max, left + delta));
        if (Math.abs(target - left) < 1) return;
        event.preventDefault();
        shelf.scrollLeft = target;
        update();
      };
      shelf.addEventListener('wheel', wheel, { passive: false });
      shelf.onkeydown = (event) => {
        if (event.target !== shelf || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        if (event.key === 'Home' || event.key === 'End') {
          shelf.scrollLeft = event.key === 'Home' ? 0 : maximum();
          update();
        } else move(event.key === 'ArrowRight' ? 1 : -1);
      };
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(update);
        observer.observe(shelf);
        cleanups.push(() => observer.disconnect());
      } else {
        window.addEventListener('resize', update);
        cleanups.push(() => window.removeEventListener('resize', update));
      }
      cleanups.push(
        () => shelf.removeEventListener('scroll', update),
        () => shelf.removeEventListener('wheel', wheel),
      );
      update();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(update);
    });
    shelfCleanup = () => cleanups.forEach((cleanup) => cleanup());
  }

  function discoveryAttribution(source, attribution) {
    let markup =
      source === 'tmdb' || attribution?.tmdb
        ? tmdbAttribution(true)
        : esc(typeof attribution === 'string' ? attribution : 'Catalog data from connected services.');
    if (attribution?.trakt)
      markup +=
        '<p>Provisionarr uses <a href="https://trakt.tv" target="_blank" rel="noopener noreferrer">Trakt</a> but is not endorsed or certified by Trakt.</p>';
    return markup;
  }

  async function renderDiscoverCategory(type, category, params = new URLSearchParams(), retry = false) {
    const generation = routeGeneration;
    const filters = categoryFilters(params);
    const page = Math.max(1, Math.min(500, Number.parseInt(params.get('page'), 10) || 1));
    const homeParams = new URLSearchParams({ type, ...Object.fromEntries(filters) });
    const home = `#/home?${homeParams}`;
    const heading = discoverCategoryNames[category];
    const retryPage = () => {
      routeGeneration += 1;
      return renderDiscoverCategory(type, category, params, true);
    };
    document.title = `${heading} · ${bootstrap.appName || 'Provisionarr'}`;
    $('#page').innerHTML =
      `<section class="discover-category-page"><nav class="title-breadcrumb"><a class="secondary" href="${esc(home)}">‹ Back to Discover</a></nav><header class="page-heading"><div><small>${type === 'series' ? 'TV SHOWS' : 'MOVIES'}</small><h1 id="category-title" tabindex="-1">${esc(heading)}</h1><p>Browsing with your selected region, provider, genre, and release filters.</p></div></header><div id="category-results" aria-busy="true"><div class="discover-loading" role="status">Loading category…</div></div><div id="category-pagination" class="catalog-pagination"></div><footer id="category-attribution" class="discover-attribution"></footer></section>`;
    try {
      const query = new URLSearchParams({
        type,
        category,
        ...Object.fromEntries(filters),
        page: String(page),
      });
      if (retry) query.set('retry', '1');
      const data = await api(`/api/discover/category?${query}`);
      if (generation !== routeGeneration) return;
      if (data.title) $('#category-title').textContent = data.title;
      const items = splitMedia(data.items || [])[type];
      const errors = Object.keys(data.errors || {});
      const unavailable = data.status === 'unavailable';
      const notice =
        data.message ||
        (errors.length || data.status === 'partial'
          ? 'Some results are temporarily unavailable. You can retry this page.'
          : '');
      $('#category-results').innerHTML =
        `${notice ? `<p class="discover-notice" role="status">${esc(notice)}</p>` : ''}${items.length ? `<div class="poster-grid discover-category-grid">${renderRail(items, 'discover-poster')}</div>` : `<div class="catalog-state"><strong>${unavailable ? 'This category is unavailable.' : 'No titles on this page.'}</strong><span>${unavailable ? 'Try again when the connected source is available.' : 'You can change your filters or continue if another page is available.'}</span></div>`}`;
      const nextPage = Number(data.nextPage);
      const next =
        Number.isInteger(nextPage) && nextPage > 0 && nextPage !== page && (data.hasMore || nextPage === 1)
          ? `<a class="secondary" href="${esc(categoryHash(type, category, filters, nextPage))}">${nextPage === 1 ? 'Restart from page 1' : 'Next page'} ›</a>`
          : '';
      const previous =
        page > 1
          ? `<a class="secondary" href="${esc(categoryHash(type, category, filters, page - 1))}">‹ Previous page</a>`
          : '';
      const end =
        !next && !unavailable && !errors.length && data.status !== 'partial' && data.hasMore === false
          ? '<span>End of available results</span>'
          : '';
      $('#category-pagination').innerHTML =
        `${previous}<span>Page ${page}</span>${next}${end}${unavailable || errors.length || data.status === 'partial' ? '<button class="secondary" id="category-retry" type="button">Retry page</button>' : ''}`;
      const timestamp = data.fetchedAt ? new Date(data.fetchedAt) : null;
      $('#category-attribution').innerHTML =
        `${timestamp && Number.isFinite(timestamp.getTime()) ? `<p>Updated <time datetime="${esc(timestamp.toISOString())}">${esc(timestamp.toLocaleString())}</time></p>` : ''}${discoveryAttribution(data.source, data.attribution)}`;
      if ($('#category-retry')) $('#category-retry').onclick = retryPage;
      bindPosters();
      $('#category-title').focus();
    } catch (error) {
      if (generation !== routeGeneration) return;
      $('#category-results').innerHTML = errorPanel(error.message, location.hash);
      const button = $('#category-results [data-retry]');
      if (button) button.onclick = retryPage;
    } finally {
      if (generation === routeGeneration) $('#category-results').setAttribute('aria-busy', 'false');
    }
  }

  function discoverFeature(catalog, type) {
    const rails = catalog?.rails || {};
    const item = splitMedia([
      ...(rails.trending || []),
      ...(rails.popular || []),
      ...(rails.newReleases || []),
    ])[type].find((row) => row.backdrop);
    if (!item) return '';
    const rating = Number(item.rating);
    const metadata = [
      item.year,
      Number.isFinite(rating) && rating > 0 ? `${rating.toFixed(1)} / 10` : '',
      type === 'series' ? 'TV series' : 'Movie',
    ]
      .filter(Boolean)
      .join(' · ');
    return `<section class="discover-feature" aria-label="Featured title"><img class="discover-backdrop" src="${esc(item.backdrop)}" alt="" fetchpriority="high"><div class="discover-feature-copy"><h2>${esc(item.title)}</h2><p class="discover-feature-meta">${esc(metadata)}</p><p class="discover-overview">${esc(item.overview || 'Explore this title and its request options.')}</p><button class="request-button" id="discover-feature-details" type="button" data-item='${esc(JSON.stringify(item))}'>More details</button></div></section>`;
  }

  function discoverContent(catalog, type, options, params = new URLSearchParams(discoverQuery)) {
    if (!catalog || catalog.status === 'unavailable')
      return `<div class="catalog-state unavailable"><strong>${type === 'series' ? 'TV' : 'Movie'} discovery is unavailable.</strong><span>${esc(catalog?.message || 'The catalog could not be loaded. Try refreshing.')}</span></div>`;
    const rails = catalog.rails || {};
    const definitions = catalog.generic
      ? [['catalog', 'Generic TV catalog']]
      : [
          ['traktTrending', 'Trending on Trakt · Last 24 hours'],
          ['traktWatched', 'Most watched on Trakt · This week'],
          ['trending', options?.configured ? 'Trending this week' : 'Trending'],
          ['newReleases', 'New releases'],
          ['popular', 'Popular'],
          ['topRated', 'Top rated'],
          ['inspired', 'Inspired by your library'],
        ];
    const shelves = definitions
      .map(([key, title]) => discoverShelf(key, title, rails[key] || [], type, params))
      .join('');
    const errors = Object.keys(catalog.errors || {});
    return `${discoverFeature(catalog, type)}${errors.length ? '<p class="discover-notice" role="status">Some shelves could not be refreshed. Available results are shown below.</p>' : ''}${shelves || `<div class="catalog-state"><strong>No titles match these filters.</strong><span>${esc(catalog.message || 'Try another service or genre, or include upcoming titles.')}</span></div>`}`;
  }

  function discoverOptionList(rows, value, allLabel = '') {
    return `${allLabel ? `<option value="">${esc(allLabel)}</option>` : ''}${(rows || []).map((row) => `<option value="${esc(row.id)}" ${String(row.id) === value ? 'selected' : ''}>${esc(row.name)}</option>`).join('')}`;
  }

  async function renderHome(params = new URLSearchParams(discoverQuery)) {
    const generation = routeGeneration;
    const type = params.get('type') === 'series' ? 'series' : 'movie';
    const state = new URLSearchParams({ type, region: params.get('region') || 'US' });
    ['provider', 'genre'].forEach((key) => {
      if (params.get(key)) state.set(key, params.get(key));
    });
    if (params.get('upcoming') === '1') state.set('upcoming', '1');
    discoverQuery = state.toString();
    $$('[data-route="home"], .brand').forEach((link) => {
      link.hash = params.size ? `#/home?${state}` : '#/home';
    });
    $('#page').innerHTML =
      `<section class="discover-page"><header class="discover-toolbar"><h1>Discover</h1><label class="discover-type"><span class="sr-only">Browse media type</span><select id="catalog-context"><option value="movie" ${type === 'movie' ? 'selected' : ''}>Movies</option><option value="series" ${type === 'series' ? 'selected' : ''}>TV shows</option></select></label>${searchBox()}<div class="discover-filters"><label>Region<select id="discover-region" disabled><option>${esc(state.get('region'))}</option></select></label><label>Provider<select id="discover-provider" disabled><option>Loading services…</option></select></label><label>Genre<select id="discover-genre" disabled><option>Loading genres…</option></select></label></div><button class="secondary discover-refresh" id="discover-refresh" type="button">↻ Refresh</button></header><div class="discover-status"><label class="catalog-upcoming"><input id="catalog-upcoming" type="checkbox" ${state.has('upcoming') ? 'checked' : ''}> Include upcoming</label><span id="discover-library-status">Checking library availability…</span><span id="discover-freshness"></span></div><p class="discover-notice" id="discover-provider-status" role="status" hidden></p><div id="discover-catalog" class="discover-catalog" aria-busy="true"><div class="discover-loading" role="status">Finding your next watch…</div></div><footer class="discover-attribution" id="discover-attribution"></footer></section>`;
    bindSearch({ upcoming: state.has('upcoming') });
    const navigate = () => {
      discoverQuery = state.toString();
      location.hash = `#/home?${state}`;
    };
    $('#catalog-context').onchange = (event) => {
      state.set('type', event.target.value);
      state.delete('genre');
      navigate();
    };
    $('#catalog-upcoming').onchange = (event) => {
      if (event.target.checked) state.set('upcoming', '1');
      else state.delete('upcoming');
      navigate();
    };
    let options = null;
    const loadOptions = (async () => {
      try {
        options = await api(
          `/api/discover/options?type=${type}&region=${encodeURIComponent(state.get('region'))}`,
        );
        if (generation !== routeGeneration) return;
        if (options.configured) {
          const regions = options.regions?.length
            ? options.regions
            : [{ id: state.get('region'), name: state.get('region') }];
          $('#discover-region').innerHTML = discoverOptionList(regions, state.get('region'));
          $('#discover-provider').innerHTML = discoverOptionList(
            options.providers,
            state.get('provider') || '',
            'All services',
          );
          $('#discover-genre').innerHTML = discoverOptionList(
            options.genres,
            state.get('genre') || '',
            'All genres',
          );
          ['region', 'provider', 'genre'].forEach((key) => {
            const select = $(`#discover-${key}`);
            select.disabled = false;
            select.onchange = () => {
              if (select.value) state.set(key, select.value);
              else state.delete(key);
              if (key === 'region') state.delete('provider');
              navigate();
            };
          });
        } else {
          $('#discover-provider').innerHTML = '<option>Services unavailable</option>';
          $('#discover-genre').innerHTML = '<option>Genres unavailable</option>';
          $('#discover-provider-status').hidden = false;
          $('#discover-provider-status').textContent =
            'Streaming discovery is not configured. Showing available recommendations from connected services.';
        }
      } catch {
        if (generation !== routeGeneration) return;
        $('#discover-provider').innerHTML = '<option>Services unavailable</option>';
        $('#discover-genre').innerHTML = '<option>Genres unavailable</option>';
        $('#discover-provider-status').hidden = false;
        $('#discover-provider-status').textContent =
          'Discovery filters are temporarily unavailable. Available catalog results are shown below.';
      }
    })();
    const load = async (refresh = false) => {
      const loadId = ++discoverLoad;
      const query = new URLSearchParams(state);
      if (refresh) query.set('refresh', '1');
      const current = () => generation === routeGeneration && loadId === discoverLoad;
      $('#discover-refresh').disabled = true;
      $('#discover-refresh').textContent = refresh ? 'Refreshing…' : 'Loading…';
      $('#discover-catalog').setAttribute('aria-busy', 'true');
      try {
        const data = await api(`/api/discover?${query}`);
        if (!current()) return;
        const catalog = type === 'series' ? data.tv : data.movies;
        $('#discover-catalog').innerHTML = discoverContent(catalog, type, options, state);
        $('#discover-library-status').textContent =
          data.libraryChecked === true
            ? 'Already in your Emby library is hidden'
            : 'Emby library filtering could not be verified';
        const fetchedAt = catalog?.fetchedAt || data.fetchedAt;
        const timestamp = fetchedAt ? new Date(fetchedAt) : null;
        $('#discover-freshness').innerHTML =
          timestamp && Number.isFinite(timestamp.getTime())
            ? `Updated <time datetime="${esc(timestamp.toISOString())}">${esc(timestamp.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</time>`
            : 'Update time unavailable';
        const source = catalog?.source || data.source || options?.source;
        const attribution = catalog?.attribution || data.attribution;
        $('#discover-attribution').innerHTML = discoveryAttribution(source, attribution);
        bindPosters();
        const feature = $('#discover-feature-details');
        if (feature) feature.onclick = () => openDetails(JSON.parse(feature.dataset.item));
        bindShelfControls();
      } catch (error) {
        if (!current()) return;
        $('#discover-catalog').innerHTML = errorPanel(error.message);
        $('#discover-library-status').textContent = 'Library filtering unavailable';
        $('#discover-freshness').textContent = 'Refresh failed';
      } finally {
        if (current()) {
          $('#discover-refresh').disabled = false;
          $('#discover-refresh').textContent = '↻ Refresh';
          $('#discover-catalog').setAttribute('aria-busy', 'false');
        }
      }
    };
    $('#discover-refresh').onclick = () => load(true);
    await Promise.all([loadOptions, load()]);
  }

  async function renderSearch(query = '', params = new URLSearchParams()) {
    const generation = routeGeneration;
    const type = ['movie', 'series'].includes(params.get('type')) ? params.get('type') : 'all',
      upcoming = params.get('upcoming') === '1',
      page = Math.max(1, Number(params.get('page')) || 1);
    const intent = searchIntent(query);
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>DISCOVER</small><h1>Find something to watch</h1><p>Search by title. Add a season when you want a specific season of a show.</p></div>${searchBox({ type, upcoming })}</section>${catalogControls({ type, upcoming })}<section class="section"><div class="section-title"><h2>${query ? `Closest matches for “${esc(query)}”` : 'Search results'}</h2></div><p class="search-note">${intent.season ? `Season ${intent.season} is used to find the show. The connected service applies its normal request defaults.` : 'Only close title matches are shown so unrelated results stay out of the way.'}</p><div id="search-categories"><div class="empty">Type a title above to begin.</div></div><div id="search-pagination" class="catalog-pagination"></div></section>`;
    bindSearch({ type, upcoming });
    bindCatalogControls({ type, upcoming, query });
    if (!query) return;
    $('#query').value = query;
    try {
      const data = await api(
        `/api/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(type)}&page=${page}${upcoming ? '&upcoming=1' : ''}`,
      );
      if (generation !== routeGeneration) return;
      const results = rankSearchResults(data.results || [], query);
      const categories = splitMedia(results);
      $('#search-categories').innerHTML = results.length
        ? searchCategory('Movies', categories.movie) + searchCategory('TV shows', categories.series)
        : `<div class="empty search-empty"><strong>No close match found.</strong><span>Try the title without extra words, or check the spelling.</span></div>`;
      $('#search-pagination').innerHTML =
        data.totalPages > 1
          ? `<span>Page ${data.page} of ${data.totalPages}</span>${page > 1 ? `<a class="secondary" href="#/search?query=${encodeURIComponent(query)}&type=${type}${upcoming ? '&upcoming=1' : ''}&page=${page - 1}">Previous</a>` : ''}${data.hasMore ? `<a class="secondary" href="#/search?query=${encodeURIComponent(query)}&type=${type}${upcoming ? '&upcoming=1' : ''}&page=${page + 1}">Next</a>` : ''}`
          : '';
      bindPosters();
    } catch (error) {
      if (generation !== routeGeneration) return;
      $('#search-categories').innerHTML = errorPanel(
        error.message,
        `#/search?query=${encodeURIComponent(query)}`,
      );
      bindRetry();
    }
  }

  async function renderLibrary(params = new URLSearchParams()) {
    const generation = routeGeneration;
    const type = ['movie', 'series'].includes(params.get('type')) ? params.get('type') : 'movie',
      sort = ['title', 'dateAdded', 'releaseYear', 'rating'].includes(params.get('sort'))
        ? params.get('sort')
        : 'title',
      page = Math.max(1, Number(params.get('page')) || 1);
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>EMBY LIBRARY</small><h1>Existing in your library</h1><p>Only titles you already own appear here. Exact release dates are shown when known.</p></div></section>${catalogControls({ type, library: true, sort })}<section class="section"><div id="library-grid" class="poster-grid"><div class="empty">Synchronizing with Emby…</div></div><div id="library-pagination" class="catalog-pagination"></div></section>`;
    bindCatalogControls({ type, library: true, sort });
    try {
      const data = await api(
        `/api/library?type=${encodeURIComponent(type)}&sort=${encodeURIComponent(sort)}&page=${page}`,
      );
      if (generation !== routeGeneration) return;
      $('#library-grid').innerHTML =
        data.status === 'unavailable'
          ? `<div class="catalog-state unavailable"><strong>Library is unavailable.</strong><span>${esc(data.message || 'Emby is not configured.')}</span></div>`
          : renderRail(data.items || [], 'library-poster', { libraryRating: sort === 'rating' });
      $('#library-pagination').innerHTML =
        data.totalPages > 1
          ? `<span>Page ${data.page} of ${data.totalPages}</span>${page > 1 ? `<a class="secondary" href="#/library?type=${type}&sort=${sort}&page=${page - 1}">Previous</a>` : ''}${data.hasMore ? `<a class="secondary" href="#/library?type=${type}&sort=${sort}&page=${page + 1}">Next</a>` : ''}`
          : '';
      bindPosters();
    } catch (error) {
      if (generation !== routeGeneration) return;
      $('#library-grid').innerHTML = errorPanel(error.message, '#/library');
      bindRetry();
    }
  }

  return {
    bindShelfControls,
    discoverShelf,
    renderDiscoverCategory,
    discoverFeature,
    discoverContent,
    renderHome,
    renderSearch,
    renderLibrary,
  };
})();
