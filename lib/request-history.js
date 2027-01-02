'use strict';

const { isDeepStrictEqual } = require('node:util');
const { readQueue, finished } = require('./download-queue');
const requestNotifications = require('./request-notifications');
function createRequestHistory({ loadRequests, writeRequests, services, api }) {
  async function requestHistory() {
    const snapshot = loadRequests(),
      normalized = (x) =>
        String(x || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
    const data = {};
    for (const s of [services.sonarr, services.radarr]) {
      const [library, queue] = await Promise.allSettled([api(s, s.library), readQueue(s, api)]);
      const libraryAvailable =
        library.status === 'fulfilled' &&
        library.value.status >= 200 &&
        library.value.status < 300 &&
        Array.isArray(library.value.data);
      data[s.id] = {
        s,
        library: libraryAvailable ? library.value.data : [],
        queue: queue.status === 'fulfilled' ? queue.value : [],
        libraryUnavailable: !libraryAvailable,
        unavailable: !libraryAvailable || queue.status !== 'fulfilled',
      };
    }
    const episodeStates = new Map();
    const ids = [
      ...new Set(
        snapshot
          .filter(
            (item) =>
              item.service === services.sonarr.label &&
              item.arrId &&
              Array.isArray(item.episodeIds) &&
              item.status !== 'pending_approval',
          )
          .map((item) => item.arrId),
      ),
    ];
    for (let i = 0; i < ids.length; i += 6)
      await Promise.all(
        ids.slice(i, i + 6).map(async (id) => {
          try {
            const response = await api(services.sonarr, `/api/v3/episode?seriesId=${encodeURIComponent(id)}`);
            if (response.status >= 200 && response.status < 300 && Array.isArray(response.data))
              episodeStates.set(id, new Map(response.data.map((episode) => [Number(episode.id), episode])));
          } catch {}
        }),
      );
    // Never apply old upstream evidence to a new or edited request.
    const before = new Map(snapshot.map((item) => [item.id, item]));
    const records = loadRequests();
    let changed = false;
    const result = records.map((item) => {
      if (!isDeepStrictEqual(before.get(item.id), item)) {
        const displayStatus = item.displayStatus || item.status || 'accepted';
        return {
          ...item,
          displayStatus,
          stage: requestStage(displayStatus),
          progress: 0,
          notificationUnavailable: true,
        };
      }
      if (item.reconciliationRequired || (item.status === 'failed' && item.failureReason))
        return { ...item, displayStatus: 'failed', stage: -1, progress: 0 };
      if (item.status === 'pending_approval')
        return { ...item, displayStatus: 'pending_approval', stage: 0, progress: 0 };
      const entry = Object.values(data).find((x) => x.s.label === item.service);
      if (!entry) return { ...item, displayStatus: item.status || 'accepted' };
      let current = item.arrId ? entry.library.find((x) => x.id === item.arrId) : null;
      if (!current) {
        current = entry.library.find((x) => normalized(x.title) === normalized(item.title));
        if (current && !item.arrId) {
          item.arrId = current.id;
          changed = true;
        }
      }
      if (!current) {
        if (
          !entry.libraryUnavailable &&
          requestCanBeStale(item) &&
          ['accepted', 'waiting'].includes(String(item.status))
        ) {
          item.status = 'stale';
          changed = true;
        }
        return {
          ...item,
          notificationUnavailable: Boolean(entry.unavailable),
          displayStatus: item.status || 'accepted',
          stage: requestStage(item.status || 'waiting'),
          progress: 0,
        };
      }
      const isSeries = entry.s.type === 'series',
        queue = requestNotifications
          .requestQueue(item, current, entry.queue, isSeries)
          .filter((row) => !finished(row));
      const q =
        queue.find(requestNotifications.failedQueueItem) ||
        queue.find((x) => x.status === 'downloading') ||
        queue[0];
      const season = item.requestedSeason ?? item.seasonNumber;
      const statistics =
        isSeries && season != null
          ? current.seasons?.find((x) => Number(x.seasonNumber) === Number(season))?.statistics
          : current.statistics;
      const scoped = isSeries && Array.isArray(item.episodeIds),
        episodeState = episodeStates.get(item.arrId);
      const files = scoped
        ? item.episodeIds.length > 0 && item.episodeIds.every((id) => episodeState?.get(Number(id))?.hasFile)
        : isSeries
          ? Number(statistics?.episodeCount) > 0 &&
            Number(statistics?.episodeFileCount) >= Number(statistics?.episodeCount)
          : Boolean(current.movieFileId || current.hasFile);
      if (files && !item.completedAt) {
        item.completedAt = new Date().toISOString();
        changed = true;
      }
      let displayStatus = files ? 'available' : item.completedAt ? 'stale' : 'waiting';
      if (q) {
        if (requestNotifications.failedQueueItem(q)) displayStatus = 'failed';
        else if (q.status === 'downloading') displayStatus = 'downloading';
        else if (q.trackedDownloadState === 'importing') displayStatus = 'importing';
        else displayStatus = 'queued';
      }
      const size = Number(q?.size || 0),
        left = Number(q?.sizeleft || 0),
        progress = size
          ? Math.max(0, Math.min(100, Math.round((1 - left / size) * 100)))
          : displayStatus === 'available'
            ? 100
            : 0;
      return {
        ...item,
        notificationUnavailable: Boolean(entry.unavailable || (scoped && !episodeState)),
        displayStatus,
        ...(isSeries ? { failureSummaries: requestNotifications.failureSummaries(queue) } : {}),
        stage: requestStage(displayStatus),
        progress,
        updatedAt: q?.estimatedCompletionTime || item.createdAt || null,
        quality: q?.quality?.quality?.name || null,
      };
    });
    if (changed) writeRequests(records);
    return result;
  }
  function requestCanBeStale(record) {
    const created = Date.parse(record?.createdAt || '');
    return Number.isFinite(created) && Date.now() - created >= 5 * 60 * 1000;
  }
  function requestStage(status) {
    const value = String(status || 'waiting');
    return (
      {
        pending_approval: 0,
        accepted: 1,
        waiting: 1,
        queued: 2,
        downloading: 3,
        importing: 4,
        available: 5,
        failed: -1,
        error: -1,
        stale: -1,
      }[value] ?? 1
    );
  }

  return { requestHistory };
}

module.exports = { createRequestHistory };
