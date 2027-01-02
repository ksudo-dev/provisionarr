'use strict';
const { readQueue, issue, finished, queueState } = require('./download-queue');

function actionable(check) {
  if (
    /^(?:UpdateCheck|ImportListStatusCheck|RemovedMovieCheck|RemovedSeriesCheck|.*MetadataChangeCheck)$/i.test(
      check.source || '',
    )
  )
    return false;
  const message = String(check.message || '');
  if (/\bimdb\b/i.test(message) && /\b(?:import lists?|lists? unavailable)\b/i.test(message)) return false;
  if (/^(?:a )?new (?:software )?update (?:is )?available/i.test(message)) return false;
  if (
    /\b(?:imdb|tmdb|themoviedb|tvdb|thetvdb|skyhook)\b/i.test(message) &&
    /\b(?:changed|removed|deleted|replaced|renamed|remapped)\b/i.test(message)
  )
    return false;
  return true;
}
function createHealth({ services, api, diskStatus }) {
  async function collectHealth(queueSnapshot) {
    const results = await Promise.all(
      Object.values(services).map(async (s) => {
        const indexer = s.id === 'prowlarr';
        const [status, health, queue] = await Promise.allSettled([
          api(s, indexer ? s.system : '/api/v3/system/status'),
          api(s, indexer ? s.health : '/api/v3/health'),
          indexer || queueSnapshot ? Promise.resolve(null) : readQueue(s, api),
        ]);
        const check =
          status.status === 'fulfilled'
            ? {
                id: s.id,
                label: s.label,
                ok: status.value.status >= 200 && status.value.status < 300,
                version: status.value.data?.version,
              }
            : { id: s.id, label: s.label, ok: false, error: status.reason.message };
        const alerts = [];
        if (health.status === 'fulfilled' && health.value.status >= 200 && health.value.status < 300) {
          for (const x of Array.isArray(health.value.data) ? health.value.data.filter(actionable) : [])
            alerts.push({
              id: `${s.id}-${indexer ? x.source || x.message : x.message}`,
              level: x.type || 'warning',
              service: s.label,
              message:
                x.message || (indexer ? 'Indexer health needs attention' : 'Health check needs attention'),
            });
        } else if (indexer)
          alerts.push({
            id: 'prowlarr-down',
            level: 'error',
            service: s.label,
            message: 'Prowlarr is unavailable.',
          });
        if (queue.status === 'rejected' && check.ok)
          alerts.push({
            id: `${s.id}-queue`,
            level: 'warning',
            service: s.label,
            message: 'The download queue could not be read.',
          });
        for (const item of queue.value || []) {
          const state = queueState(item);
          if (finished(item) || !['warning', 'failed', 'importBlocked'].includes(state)) continue;
          alerts.push({
            id: `queue-${s.id}-${item.id}`,
            downloadId: `${s.id}-${item.id}`,
            level: state === 'failed' ? 'error' : 'warning',
            service: s.label,
            title: item.title || 'Unknown download',
            state,
            message:
              issue(item) ||
              (state === 'failed' ? 'Download failed.' : 'Review this release in the download queue.'),
          });
        }
        return { check, alerts };
      }),
    );
    const checks = results.map((result) => result.check);
    const disk = await diskStatus();
    const alerts = [];
    if (disk.low)
      alerts.push({
        id: 'disk',
        level: 'warning',
        service: 'Storage',
        message: disk.error || `Only ${disk.freeGb} GB (${disk.freePercent}%) remains on the media disk.`,
      });
    checks
      .filter((x) => !x.ok && !results.some((r) => r.alerts.some((a) => a.id === `${x.id}-down`)))
      .forEach((x) =>
        alerts.push({ id: x.id, level: 'error', service: x.label, message: 'Service is unavailable.' }),
      );
    for (const result of results) alerts.push(...result.alerts);
    const snapshot = await queueSnapshot;
    if (snapshot) {
      for (const service of snapshot.unavailable)
        if (checks.find((c) => c.id === service)?.ok)
          alerts.push({
            id: `${service}-queue`,
            level: 'warning',
            service: services[service].label,
            message: 'The download queue could not be read.',
          });
      for (const row of snapshot.rows) {
        if (!['warning', 'failed', 'importBlocked'].includes(row.state) && !row.unsafeRejected) continue;
        const { id, canDelete, canReplace, canRecheck, title, state, service } = row;
        alerts.push({
          id: `queue-${id}`,
          downloadId: id,
          title,
          state,
          service,
          level: state === 'failed' || row.unsafeRejected ? 'error' : 'warning',
          message:
            row.error ||
            (row.unsafeRejected
              ? 'Potentially unsafe release.'
              : 'Review this release in the download queue.'),
          controls: { id, canDelete, canReplace, canRecheck },
        });
      }
    }
    return {
      checkedAt: new Date().toISOString(),
      services: checks,
      disk,
      alerts,
      readOnly: snapshot?.readOnly,
    };
  }
  let healthMemo = { value: null, expires: 0, promise: null };
  async function health(refresh = false) {
    const now = Date.now();
    if (!refresh && healthMemo.value && healthMemo.expires > now) return healthMemo.value;
    if (healthMemo.promise) return healthMemo.promise;
    healthMemo.promise = collectHealth().then(
      (value) => {
        healthMemo = { value, expires: Date.now() + 15000, promise: null };
        return value;
      },
      (error) => {
        healthMemo.promise = null;
        throw error;
      },
    );
    return healthMemo.promise;
  }

  return { health, operationalHealth: collectHealth };
}
module.exports = { createHealth };
