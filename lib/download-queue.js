'use strict';
async function readQueue(service, api) {
  const records = [];
  for (let page = 1; page <= 100; page++) {
    const response = await api(
      service,
      `/api/v3/queue?page=${page}&pageSize=100&${service.type === 'series' ? 'includeUnknownSeriesItems=true&includeEpisode=true' : 'includeUnknownMovieItems=true'}`,
    );
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data?.records))
      throw new Error('Request queue unavailable.');
    records.push(...response.data.records);
    if (records.length >= Number(response.data.totalRecords || 0)) return records;
    if (!response.data.records.length) throw new Error('Incomplete queue.');
  }
  throw new Error('Request queue exceeds the supported page limit.');
}

function finished(item) {
  return (
    ['imported', 'removed', 'ignored'].includes(item.trackedDownloadState) ||
    ['imported', 'removed'].includes(item.status)
  );
}

function issue(item) {
  const details = (item.statusMessages || []).flatMap((entry) =>
    entry.messages?.length ? entry.messages : [entry.message || entry.title],
  );
  return [
    ...new Set(
      [item.errorMessage, ...details].filter(
        (value) => typeof value === 'string' && value && value !== item.title,
      ),
    ),
  ].join('; ');
}

function queueState(item, torrent) {
  const state = item?.trackedDownloadState;
  if (
    item?.status === 'failed' ||
    item?.trackedDownloadStatus === 'error' ||
    ['failed', 'importFailed', 'failedPending'].includes(state)
  )
    return 'failed';
  if (state === 'importBlocked' || (state === 'importPending' && item.trackedDownloadStatus === 'warning'))
    return 'importBlocked';
  if (item?.trackedDownloadStatus === 'warning') return 'warning';
  if (state === 'importing') return 'importing';
  if (state === 'importPending' || item?.status === 'completed') return 'importPending';
  if (['error', 'missingFiles'].includes(torrent?.state)) return 'failed';
  if (['pausedDL', 'pausedUP', 'stoppedDL', 'stoppedUP'].includes(torrent?.state)) return 'paused';
  if (['checkingDL', 'checkingUP', 'checkingResumeData'].includes(torrent?.state)) return 'checking';
  if (['queuedDL', 'queuedUP'].includes(torrent?.state)) return 'queued';
  if (torrent?.state === 'stalledDL') return 'stalled';
  if (['downloading', 'forcedDL', 'metaDL', 'allocating'].includes(torrent?.state)) return 'downloading';
  if (['uploading', 'stalledUP', 'forcedUP'].includes(torrent?.state)) return 'seeding';
  return item?.status || 'queued';
}

function makeRow(x, torrent, serviceId) {
  const state = queueState(x, torrent);
  const size = torrent?.size || x?.size || 0;
  const left = torrent?.amount_left ?? x?.sizeleft;
  const complete =
    ['importPending', 'importBlocked', 'importing'].includes(state) || x?.status === 'completed';
  const fraction = complete ? 1 : (torrent?.progress ?? (size && left != null ? 1 - left / size : 0));
  const progress = Math.min(100, Math.max(0, Math.round(fraction * 100)));
  const row = {
    id: `${serviceId}-${x?.id ?? torrent?.hash}`,
    arrId: x?.id,
    episodeId: x?.episodeId ?? x?.episode?.id ?? null,
    movieId: x?.movieId ?? null,
    serviceId,
    service: serviceId === 'sonarr' ? 'TV' : serviceId === 'radarr' ? 'Movies' : 'qBittorrent',
    title: x?.title || x?.series?.title || x?.movie?.title || torrent?.name || 'Unknown download',
    downloadId: x?.downloadId || torrent?.hash || null,
    hash: torrent?.hash || null,
    progress,
    state,
    status: x?.status || null,
    trackedStatus: x?.trackedDownloadStatus || null,
    trackedState: x?.trackedDownloadState || null,
    speed: torrent?.dlspeed || 0,
    uploadSpeed: torrent?.upspeed || 0,
    eta:
      state === 'downloading' && progress < 100 && torrent?.eta > 0 && torrent.eta < 8640000
        ? torrent.eta
        : 0,
    size,
    amountLeft: complete ? 0 : (left ?? null),
    category: torrent?.category || '',
    error: x ? issue(x) : state === 'failed' ? 'qBittorrent reports an error.' : '',
    importing: state === 'importing',
    sourceTitle: x?.sourceTitle || torrent?.name || x?.title || '',
    canRecheck: /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(torrent?.hash || ''),
    canRejectThroughArr: Boolean(x),
  };
  const evidence = `${row.sourceTitle || ''} ${row.error || ''}`;
  row.unsafeRejected =
    /\.(?:exe|scr|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|sh|bash|zsh|fish|py|pl|rb|jar|msi|apk|zip|rar|7z|tar|gz|bz2|xz)(?:\s|$|[.()[\]_-])/i.test(
      evidence,
    ) || /executable|script file|archive contains|blocked extension/i.test(evidence);

  return row;
}
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
function createDownloads({ services, api, qbit, formEncode, readOnly = false }) {
  async function downloadSnapshot() {
    const sources = ['sonarr', 'radarr'];
    const results = await Promise.allSettled([
      ...sources.map((id) => readQueue(services[id], api)),
      qbit('/api/v2/torrents/info'),
    ]);
    const client = results[2].value;
    const connected = client?.status >= 200 && client.status < 300 && Array.isArray(client.data);
    const torrents = new Map(
      (connected ? client.data : []).filter((t) => t.hash).map((t) => [String(t.hash).toLowerCase(), t]),
    );
    const rows = [],
      unavailable = [],
      groups = new Map();
    for (const [i, id] of sources.entries()) {
      if (results[i].status === 'rejected') {
        unavailable.push(id);
        continue;
      }
      for (const x of results[i].value) {
        const key = String(x.downloadId || '').toLowerCase();
        if (key) {
          const group = groups.get(key) ?? { service: id, targets: new Set(), count: 0, locked: false };
          group.count++;
          group.targets.add(id === 'sonarr' ? (x.episodeId ?? x.episode?.id) : x.movieId);
          group.locked ||= group.service !== id || finished(x) || x.trackedDownloadState === 'importing';
          groups.set(key, group);
        }
        if (!finished(x)) rows.push(makeRow(x, torrents.get(key), id));
      }
    }
    for (const group of groups.values()) {
      group.ids = [...group.targets].sort((a, b) => a - b);
      group.searchable = group.ids.every(positiveId);
    }
    for (const row of rows) {
      const group = groups.get(String(row.downloadId || '').toLowerCase());
      row.targets = group?.ids || [];
      row.releaseCount = group?.count || 1;
      row.canDelete = !!group && !group.locked && positiveId(row.arrId);
      row.canReplace = row.canDelete && group.searchable;
    }
    if (!unavailable.length)
      for (const [hash, t] of torrents) {
        if (
          groups.has(hash) ||
          !['radarr', 'tv-sonarr'].includes(t.category) ||
          t.progress >= 1 ||
          /UP$/.test(t.state)
        )
          continue;
        const row = makeRow(null, t, 'qbit');
        row.canDelete = row.canRecheck;
        row.canReplace = false;
        rows.push(row);
      }
    return {
      checkedAt: new Date().toISOString(),
      client: 'qBittorrent',
      connected,
      unavailable,
      readOnly,
      rows,
    };
  }
  function publicDownloads(snapshot) {
    return {
      ...snapshot,
      rows: snapshot.rows.map(({ hash, downloadId, sourceTitle, targets, ...safe }) => safe),
    };
  }

  async function downloadTarget(id, action) {
    if (readOnly) throw new Error('Download changes are disabled on this instance.');
    const snapshot = await downloadSnapshot();
    const item = snapshot.rows.find((row) => row.id === id);
    if (!item) throw new Error('Download no longer exists or its queue is unavailable.');
    if (
      action === 'recheck'
        ? !item.canRecheck
        : action === 'delete'
          ? !item.canDelete
          : action !== 'refetch' || !item.canReplace
    )
      throw new Error('This action is unavailable for the current queue item.');
    return item;
  }
  const busy = new Set();
  async function downloadAction(id, action, expected) {
    const key = String(expected?.downloadId || id).toLowerCase();
    if (busy.has(key)) throw new Error('A download change is already in progress.');
    busy.add(key);
    try {
      const item = await downloadTarget(id, action);
      if (action === 'recheck') {
        const r = await qbit('/api/v2/torrents/recheck', 'POST', formEncode({ hashes: item.hash }));
        if (r.status < 200 || r.status >= 300)
          throw new Error('qBittorrent could not recheck this download.');
        return { ok: true, message: 'Recheck started.' };
      }
      if (
        !expected ||
        ['serviceId', 'arrId', 'downloadId', 'title', 'hash', 'releaseCount', 'unsafeRejected'].some(
          (k) => item[k] !== expected[k],
        ) ||
        JSON.stringify(item.targets) !== JSON.stringify(expected.targets)
      )
        throw new Error('The download changed after confirmation. Refresh before trying again.');
      const replace = action === 'refetch';
      const service = services[item.serviceId];
      const result =
        item.serviceId === 'qbit'
          ? await qbit(
              '/api/v2/torrents/delete',
              'POST',
              formEncode({ hashes: item.hash, deleteFiles: 'true' }),
            )
          : await api(
              service,
              `/api/v3/queue/${item.arrId}?removeFromClient=true&blocklist=${replace}&skipRedownload=true`,
              'DELETE',
            );
      if (result.status < 200 || result.status >= 300)
        throw new Error('The download could not be deleted. Check the queue before retrying.');
      if (!replace) return { ok: true, message: 'Download removed. No replacement requested.' };
      // Suppress automatic redownload above so we issue only the scoped search.
      const command =
        item.serviceId === 'sonarr'
          ? { name: 'EpisodeSearch', episodeIds: item.targets }
          : { name: 'MoviesSearch', movieIds: item.targets };
      const search = await api(service, '/api/v3/command', 'POST', command).catch(() => null);
      if (!search || search.status < 200 || search.status >= 300)
        return {
          ok: false,
          removed: true,
          message:
            'Download removed and blocklisted. Check the service before retrying the unconfirmed search.',
        };
      return { ok: true, message: 'Download removed and replacement search started.' };
    } finally {
      busy.delete(key);
    }
  }
  return { downloadSnapshot, publicDownloads, downloadTarget, downloadAction };
}
module.exports = { createDownloads, readQueue, finished, issue, queueState };
