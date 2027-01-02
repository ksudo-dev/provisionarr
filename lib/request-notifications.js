const FAILURE_BATCH_MS = 5 * 60 * 1000;

function requestKey(item) {
  return JSON.stringify([
    item.id || null,
    item.service,
    item.arrId || item.title,
    item.requestedBy || null,
    item.requestedSeason ?? item.seasonNumber ?? null,
  ]);
}

function failedQueueItem(item) {
  return item.status === 'failed' || item.trackedDownloadStatus === 'error';
}

function requestQueue(item, current, queue, isSeries) {
  const season = item.requestedSeason ?? item.seasonNumber;
  const episodeIds = Array.isArray(item.episodeIds) ? new Set(item.episodeIds.map(Number)) : null;
  return queue.filter((row) =>
    isSeries
      ? row.seriesId === current.id &&
        (episodeIds
          ? episodeIds.has(Number(row.episodeId ?? row.episode?.id))
          : season == null || Number(row.seasonNumber ?? row.episode?.seasonNumber) === Number(season))
      : row.movieId === current.id,
  );
}

function failureSummaries(queue) {
  const seasons = new Map();
  for (const row of queue.filter(failedQueueItem)) {
    const season = row.seasonNumber ?? row.episode?.seasonNumber ?? null;
    if (!seasons.has(season)) seasons.set(season, { episodes: new Set(), unknown: new Set() });
    const group = seasons.get(season),
      episode = row.episodeId ?? row.episode?.id;
    if (episode != null) group.episodes.add(episode);
    else group.unknown.add(row.downloadId ?? row.id);
  }
  return [...seasons].map(([seasonNumber, group]) => ({
    seasonNumber,
    failedEpisodeCount: group.episodes.size,
    unknownDownloadCount: group.unknown.size,
  }));
}

function failureEmails(requests, users, previous, now) {
  const groups = new Map();
  for (const item of requests) {
    if (item.notificationUnavailable || item.status === 'pending_approval') continue;
    if ((item.displayStatus || item.status) !== 'failed') continue;
    const recipients = users.filter((user) => user.role === 'owner' || user.id === item.requestedBy);
    const summaries = item.failureSummaries?.length
      ? item.failureSummaries
      : [{ seasonNumber: item.requestedSeason ?? item.seasonNumber ?? null }];
    for (const summary of summaries)
      for (const recipient of recipients) {
        const key = JSON.stringify([
          item.service,
          item.arrId || item.title,
          summary.seasonNumber,
          recipient.id,
        ]);
        const existing = groups.get(key);
        if (!existing || (summary.failedEpisodeCount || 0) > (existing.summary.failedEpisodeCount || 0))
          groups.set(key, { item, summary, recipient });
      }
  }
  const unavailable = new Set(
    requests.filter((item) => item.notificationUnavailable).map((item) => item.service),
  );
  const batches = Object.fromEntries(
      Object.entries(previous).filter(([key]) => {
        try {
          return unavailable.has(JSON.parse(key)[0]);
        } catch {
          return false;
        }
      }),
    ),
    emails = [];
  for (const [key, { item, summary, recipient }] of groups) {
    const batch = { ...(previous[key] || { firstSeen: now, sent: false }) };
    batches[key] = batch;
    const television = item.service === 'TV';
    if (batch.sent || (television && now - batch.firstSeen < FAILURE_BATCH_MS)) continue;
    const title = `${item.title}${summary.seasonNumber == null ? '' : ` — Season ${summary.seasonNumber}`}`;
    const count = summary.failedEpisodeCount || 0,
      unknown = summary.unknownDownloadCount || 0;
    const detail = television
      ? `${count ? `${count} episode${count === 1 ? '' : 's'} failed to download or import.` : 'Downloads need attention; the failed episode count is unavailable.'}${unknown ? ` ${unknown} additional download${unknown === 1 ? '' : 's'} could not be mapped to individual episodes.` : ''}`
      : 'Failed to download or import.';
    emails.push({
      recipient,
      subject: `${title} needs attention`,
      text: `${title}: ${detail} Open Provisionarr to review it.`,
    });
    batch.sent = true;
  }
  return { batches, emails };
}

module.exports = {
  requestKey,
  failedQueueItem,
  requestQueue,
  failureSummaries,
  failureEmails,
  FAILURE_BATCH_MS,
};
