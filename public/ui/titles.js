const {
  titlePath,
  openDetails,
  titleStorage,
  titlePageContent,
  tmdbAttribution,
  renderTitle,
  prepareMediaProposal,
} = (() => {
  function titlePath(item) {
    const supplied = String(item?.detailPath || '');
    if (/^#\/title\/(movie|series)\/(tmdb|tvdb|emby|arr)\/[a-zA-Z0-9_-]+$/.test(supplied)) return supplied;
    const identity = String(item?.identity || '').match(
      /^(movie|series):(tmdb|tvdb|emby|arr):([a-zA-Z0-9_-]+)$/,
    );
    if (identity) return `#/title/${identity[1]}/${identity[2]}/${identity[3]}`;
    return '';
  }

  function openDetails(item) {
    const path = titlePath(item);
    if (!path) {
      showToast('Details are unavailable for this title. Refresh the catalog and try again.');
      return;
    }
    const current = location.hash;
    let from = current.startsWith('#/title/')
      ? safeBrowseHash(new URLSearchParams(current.split('?')[1] || '').get('from'))
      : safeBrowseHash(current);
    if (from === '#/home' && discoverQuery) from = `#/home?${discoverQuery}`;
    location.hash = `${path}?${new URLSearchParams({ from })}`;
  }

  function titleAvailability(value) {
    const labels = {
      available: 'Available in your library',
      in_library: 'Available in your library',
      partial: 'Partially available',
      missing: 'Not in your library',
      unavailable: 'Availability unavailable',
      unknown: 'Availability unknown',
      monitored: 'Monitored by the media service',
      requested: 'Requested',
      downloading: 'Downloading',
    };
    return typeof value === 'object' && value
      ? value.label || labels[value.status] || 'Availability unknown'
      : labels[value] || 'Availability unknown';
  }

  function titleDate(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime())
      ? date.toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        })
      : '';
  }

  function titleFileSize(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value)) || Number(value) < 0)
      return 'Size unavailable';
    const bytes = Number(value);
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)) - 1, units.length - 1);
    return `${(bytes / 1024 ** (unit + 1)).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[unit]}`;
  }

  function tmdbAttribution(includeAvailability = false) {
    return `<a href="https://www.themoviedb.org/about/logos-attribution" target="_blank" rel="noopener noreferrer"><img src="/brand/tmdb.svg" width="92" alt="TMDB"></a><p>This product uses the TMDB API but is not endorsed or certified by TMDB.${includeAvailability ? ' Streaming availability data provided by <a href="https://www.justwatch.com" target="_blank" rel="noopener noreferrer">JustWatch</a>. Provider filters show subscription availability in the selected region.' : ''}</p>`;
  }

  function titleStorage(files) {
    if (!bootstrap.ownerAuthenticated) return '';
    const groups = new Map();
    for (const file of Array.isArray(files) ? files : []) {
      const season = file.seasonNumber;
      const label =
        season !== null && season !== undefined
          ? Number(season) === 0
            ? 'Specials'
            : `Season ${season}`
          : 'Media files';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(file);
    }
    const fileMarkup = (file) =>
      `<article class="title-file"><div><strong>${esc([file.episodeNumber !== null && file.episodeNumber !== undefined ? `Episode ${file.episodeNumber}` : '', file.source].filter(Boolean).join(' · ') || 'Media file')}</strong><span>${esc([titleFileSize(file.sizeBytes), file.quality, file.resolution, file.videoCodec, file.audioCodec].filter(Boolean).join(' · '))}</span></div>${file.path ? `<code>${esc(file.path)}</code>` : '<p class="title-muted">File location unavailable.</p>'}</article>`;
    return `<section class="title-section title-storage"><header><div><small>ADMINISTRATOR ONLY</small><h2>Files and storage</h2></div></header>${groups.size ? `<div class="title-file-groups">${[...groups].map(([label, rows]) => `<details class="title-season title-file-group" ${groups.size === 1 && rows.length <= 3 ? 'open' : ''}><summary><span><strong>${esc(label)}</strong><small>${rows.length} ${rows.length === 1 ? 'file' : 'files'}</small></span></summary><div class="title-file-list">${rows.map(fileMarkup).join('')}</div></details>`).join('')}</div>` : '<p class="title-muted">No file information is available from the connected media services.</p>'}</section>`;
  }

  function titleSeasons(seasons) {
    if (!Array.isArray(seasons) || !seasons.length)
      return '<section class="title-section"><h2>Seasons and episodes</h2><p class="title-muted">Season and episode information is currently unavailable.</p></section>';
    return `<section class="title-section"><h2>Seasons and episodes</h2><div class="title-seasons">${seasons
      .map((season, index) => {
        const episodes = Array.isArray(season.episodes) ? season.episodes : [];
        const counts = Number.isFinite(season.episodeCount)
          ? `${season.episodeCount} episode${season.episodeCount === 1 ? '' : 's'}${Number.isFinite(season.availableEpisodeCount) ? ` · ${season.availableEpisodeCount} available` : ''}`
          : '';
        return `<details class="title-season" ${index === 0 ? 'open' : ''}><summary><span><strong>${esc(season.name || (season.seasonNumber === 0 ? 'Specials' : `Season ${season.seasonNumber}`))}</strong><small>${esc([counts, titleAvailability(season.availability)].filter(Boolean).join(' · '))}</small></span></summary><div class="title-season-body">${season.overview ? `<p>${esc(season.overview)}</p>` : ''}${season.mediaRef && season.requestable !== false ? `<button type="button" class="secondary" data-season-request="${index}">${bootstrap.ownerAuthenticated ? 'Download' : 'Request'} ${season.seasonNumber === 0 ? 'specials' : `season ${esc(season.seasonNumber)}`}</button>` : season.requestUnavailableReason ? `<p class="title-muted">${esc(season.requestUnavailableReason)}</p>` : ''}${episodes.length ? `<ol class="title-episodes">${episodes.map((episode) => `<li><span class="title-episode-number" aria-label="Episode ${esc(episode.episodeNumber)}">${esc(episode.episodeNumber ?? '—')}</span><div><h3>${esc(episode.title || 'Untitled episode')}</h3><p class="title-episode-meta">${esc([titleDate(episode.airDate), episode.runtimeMinutes ? `${episode.runtimeMinutes} min` : '', titleAvailability(episode.availability)].filter(Boolean).join(' · '))}</p>${episode.overview ? `<p>${esc(episode.overview)}</p>` : ''}</div></li>`).join('')}</ol>` : '<p class="title-muted">Episode details are unavailable.</p>'}</div></details>`;
      })
      .join('')}</div></section>`;
  }

  function titleRequestActions(data, type) {
    const item = data.item || {},
      requestCard = type === 'series' ? data.allSeasons : item;
    const canRequest = requestCard?.requestable !== false && Boolean(requestCard?.mediaRef);
    const canCheckCollection =
      type === 'movie' && /^[1-9]\d*$/.test(String(item.tmdbId || '')) && Boolean(item.collectionRef);
    return `<div class="title-request-actions">${canRequest ? `<button class="request-button" id="request-now" type="button">${type === 'series' ? 'Request all seasons' : 'Request download'}</button>` : ''}${canCheckCollection ? '<button class="secondary" id="request-collection" type="button">Request collection</button>' : ''}</div>${canRequest && type === 'series' ? '<p class="title-request-note">All regular seasons; specials stay separate. Review the episode total before confirming.</p>' : ''}${!canRequest ? `<p class="title-request-note">${esc(item.requestUnavailableReason || 'This title is not currently available to request.')}</p>` : ''}`;
  }

  function titlePageContent(data, type, from) {
    const item = data.item || {};
    const genres = (item.genreNames || item.genres || [])
      .map((genre) => (typeof genre === 'string' ? genre : genre.name))
      .filter(Boolean);
    const rating = Number(item.rating);
    const facts = [
      [type === 'series' ? 'First aired' : 'Released', titleDate(item.releaseDate) || item.year],
      ['Runtime', item.runtimeMinutes ? `${item.runtimeMinutes} minutes` : ''],
      [
        'Rating',
        item.rating !== null && item.rating !== undefined && Number.isFinite(rating) && rating > 0
          ? `${rating.toFixed(1)} / 10`
          : '',
      ],
      ['Content rating', item.contentRating],
      ['Studio', (item.studioNames || []).join(', ')],
    ].filter(([, value]) => value);
    const requests = Array.isArray(data.requests) ? data.requests : [];
    const errors = Array.isArray(data.errors) ? data.errors : [];
    return `<article class="title-page"><nav class="title-breadcrumb" aria-label="Title navigation"><a class="secondary" href="${esc(from)}">‹ Back to ${from.startsWith('#/library') ? 'library' : from.startsWith('#/search') ? 'search' : from.startsWith('#/discover/') ? 'category' : 'Discover'}</a><button class="text-button" id="title-refresh" type="button">Refresh details</button></nav><section class="title-hero">${item.backdrop ? `<img class="title-backdrop" src="${esc(item.backdrop)}" alt="">` : ''}<div class="title-hero-content">${item.poster ? `<img class="title-cover" src="${esc(item.poster)}" alt="${esc(item.title)} poster">` : '<div class="title-cover title-cover-empty">No artwork available</div>'}<div class="title-heading"><small>${type === 'series' ? 'TV SERIES' : 'MOVIE'}${item.year ? ` · ${esc(item.year)}` : ''}</small><h1 tabindex="-1" id="title-heading">${esc(item.title || 'Title details')}</h1>${item.tagline ? `<p class="title-tagline">${esc(item.tagline)}</p>` : ''}<div class="title-genres">${genres.map((genre) => `<span>${esc(genre)}</span>`).join('')}</div><p class="title-availability">${esc(titleAvailability(data.availability))}</p>${titleRequestActions(data, type)}</div></div></section>${errors.length || data.status === 'partial' ? '<p class="discover-notice" role="status">Some details could not be loaded. Available information is shown below; refresh to try again.</p>' : ''}<div class="title-main"><section class="title-section"><h2>Overview</h2><p class="title-synopsis">${esc(item.overview || 'A synopsis is not currently available.')}</p>${facts.length ? `<dl class="title-facts">${facts.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''}</section>${requests.length ? `<section class="title-section title-requests"><h2>Your requests</h2>${requests.map((request) => `<p><strong>${esc(friendlyStatus(request.displayStatus || request.status))}</strong>${request.requestedSeason !== null && request.requestedSeason !== undefined ? (Number(request.requestedSeason) === 0 ? ' · Specials' : ` · Season ${esc(request.requestedSeason)}`) : ''}${request.createdAt ? ` · ${esc(titleDate(request.createdAt))}` : ''}</p>`).join('')}</section>` : ''}${type === 'series' ? titleSeasons(data.seasons) : ''}${
      Array.isArray(item.cast) && item.cast.length
        ? `<section class="title-section"><h2>Cast</h2><div class="title-cast" tabindex="0" role="region" aria-label="Cast">${item.cast
            .slice(0, 20)
            .map(
              (person) =>
                `<article>${person.profile ? `<img src="${esc(person.profile)}" alt="" loading="lazy">` : '<div class="title-cast-empty" aria-hidden="true"></div>'}<strong>${esc(person.name)}</strong>${person.character ? `<span>${esc(person.character)}</span>` : ''}</article>`,
            )
            .join('')}</div></section>`
        : ''
    }${titleStorage(data.storage)}</div>${data.attribution?.tmdb || data.sources?.includes('tmdb') || data.source === 'tmdb' ? `<footer class="discover-attribution">${tmdbAttribution()}</footer>` : ''}</article>`;
  }

  async function renderTitle(type, source, id, params = new URLSearchParams()) {
    const generation = routeGeneration;
    const from = safeBrowseHash(params.get('from'));
    $('#page').innerHTML = '<div class="discover-loading" role="status">Loading title details…</div>';
    try {
      const data = await api(
        `/api/titles/${encodeURIComponent(type)}/${encodeURIComponent(source)}/${encodeURIComponent(id)}`,
      );
      if (generation !== routeGeneration) return;
      if (!data.item) throw new Error('Details for this title are currently unavailable.');
      activeItem = data.item;
      document.title = `${data.item.title || 'Title details'} · ${bootstrap.appName || 'Provisionarr'}`;
      $('#page').innerHTML = titlePageContent(data, type, from);
      $('#title-heading').focus({ preventScroll: true });
      $('#title-refresh').onclick = () => route();
      if ($('#request-now'))
        $('#request-now').onclick = () =>
          prepareMediaProposal((type === 'series' ? data.allSeasons : data.item).mediaRef, {
            ...data.item,
            allSeasons: type === 'series',
          });
      if ($('#request-collection'))
        $('#request-collection').onclick = () =>
          prepareMediaProposal(data.item.collectionRef, data.item, 'collection');
      $$('[data-season-request]').forEach(
        (button) =>
          (button.onclick = () => {
            const season = data.seasons[Number(button.dataset.seasonRequest)];
            prepareMediaProposal(season.mediaRef, {
              title: `${data.item.title} · ${season.name || `Season ${season.seasonNumber}`}`,
            });
          }),
      );
    } catch (error) {
      if (generation !== routeGeneration) return;
      $('#page').innerHTML =
        `<nav class="title-breadcrumb"><a class="secondary" href="${esc(from)}">‹ Back to browsing</a></nav>${errorPanel(error.message, location.hash)}`;
      bindRetry();
    }
  }

  async function prepareMediaProposal(mediaRef, item = activeItem, scope) {
    const current = viewGuard();
    if (!bootstrap.authenticated) return goSignIn('Sign in before requesting a title.');
    try {
      const preview = await api('/api/requests/preview', {
        method: 'POST',
        body: JSON.stringify({ mediaRef, ...(scope === 'collection' ? { scope } : {}) }),
      });
      if (!current()) return;
      showProposal({ mediaRef, title: item?.title || 'this title', ...preview });
    } catch (error) {
      showToast(error.message);
      window.ProvisionarrTutorial?.failed();
    }
  }

  function showProposal(proposal) {
    const current = viewGuard();
    const collection = Array.isArray(proposal.items);
    const labels = {
      requestable: 'Request',
      available: 'Already available',
      downloading: 'Already downloading',
      unreleased: 'Unreleased — skipped',
      excluded: 'Excluded by administrator',
      requested: 'Already requested',
    };
    const empty = proposal.cost === 0;
    $('#confirm-body').innerHTML = `<section class="confirm-card">
      <small>REQUEST CONFIRMATION</small>
      <h2>${bootstrap.ownerAuthenticated ? 'Download' : 'Request'} “${esc(proposal.collectionName || proposal.title)}”?</h2>
      <p>${bootstrap.ownerAuthenticated ? 'Provisionarr will search for the selected missing items, preserving existing paths and quality settings. New titles use your saved defaults.' : 'Your request will start automatically while storage and your request allotment allow it. If capacity is tight, it will wait for the system administrator.'}</p>
      ${Number.isInteger(proposal.cost) ? `<p><strong>${proposal.cost} download item${proposal.cost === 1 ? '' : 's'}</strong>${proposal.allSeasons ? ' across all regular seasons' : ''}. Existing files and active downloads are skipped.${proposal.allSeasons ? ' Specials and future episodes are excluded.' : ''}</p>` : ''}
      ${collection ? `<p>Each missing movie counts as one item. Requests above your limits wait for administrator approval. Future releases are excluded; later collection additions are not requested automatically.</p><ul class="request-preview-items" aria-label="Collection request preview">${proposal.items.map((item) => `<li><span><strong>${esc(item.title)}</strong>${item.year ? ` <small>(${esc(item.year)})</small>` : ''}</span><span class="request-preview-status">${esc(labels[item.status] || 'Unavailable')}</span></li>`).join('')}</ul>` : ''}
      ${empty ? '<p role="status">There are no missing items available to request.</p>' : ''}
      <div class="storage-guidance">Provisionarr is a privately operated library with finite storage. Some titles or releases may be unavailable.</div>
      <div class="confirm-actions"><button class="request-button" id="confirm-action" ${empty ? 'disabled' : ''}>${bootstrap.ownerAuthenticated ? 'Download now' : 'Request download'}</button><button class="secondary" id="cancel-action">${empty ? 'Close' : 'Cancel'}</button></div>
    </section>`;
    $('#confirm-dialog').showModal();
    $('#confirm-action').onclick = async () => {
      if (empty) return;
      $('#confirm-action').disabled = true;
      try {
        const result = await api('/api/requests', {
          method: 'POST',
          body: JSON.stringify({ mediaRef: proposal.mediaRef, previewId: proposal.previewId }),
        });
        if (!current()) return;
        $('#confirm-dialog').close();
        window.ProvisionarrTutorial?.requested();
        showToast(result.message || `${result.title} was requested.`);
        if (location.hash.startsWith('#/requests')) refreshAfter(current, renderRequests, 500);
        if (location.hash.startsWith('#/title/')) route();
      } catch (error) {
        $('#confirm-action').disabled = false;
        showToast(error.message);
        window.ProvisionarrTutorial?.failed();
      }
    };
    $('#cancel-action').onclick = async () => {
      $('#confirm-dialog').close();
    };
  }

  return {
    titlePath,
    openDetails,
    titleStorage,
    titlePageContent,
    tmdbAttribution,
    renderTitle,
    prepareMediaProposal,
  };
})();
