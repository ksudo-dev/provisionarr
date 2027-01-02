function matchesAcceptedRequest(admission, row, services) {
  const metadata = admission.metadata;
  if (
    !row ||
    !metadata ||
    row.status !== 'accepted' ||
    row.reconciliationRequired ||
    row.requestedBy !== admission.userId ||
    row.service !== services[metadata.service]?.label ||
    !Number.isSafeInteger(row.arrId) ||
    row.arrId < 1
  )
    return false;
  if (metadata.service === 'radarr') return metadata.tmdbId && Number(metadata.tmdbId) === Number(row.tmdbId);
  if (
    metadata.service !== 'sonarr' ||
    !metadata.tvdbId ||
    Number(row.tvdbId) !== Number(metadata.tvdbId) ||
    (row.requestedSeason ?? null) !== (metadata.seasonNumber ?? null) ||
    Boolean(metadata.allSeasons) !== Boolean(row.allSeasons)
  )
    return false;
  if (!Array.isArray(row.episodeIds)) return false;
  const ids = new Set(row.episodeIds.map((id) => 'sonarr:episode:' + id));
  return (
    ids.size === admission.cost &&
    admission.identities.length === ids.size &&
    admission.identities.every((identity) => ids.has(identity))
  );
}

function recoverAdmissions(store, records, services) {
  const requests = new Map(records.map((row) => [row.id, row]));
  for (const admission of store.admissionsFor()) {
    // Dispatch is persisted before any upstream mutation.
    if (admission.state === 'reserved') {
      store.transition(admission.id, 'released', { reconciliation: 'restart_before_dispatch' });
      continue;
    }
    if (!['dispatching', 'uncertain'].includes(admission.state)) continue;
    const row = requests.get(admission.requestId);
    if (matchesAcceptedRequest(admission, row, services)) {
      const acceptedAt = Number.isFinite(Date.parse(row.createdAt))
        ? row.createdAt
        : new Date().toISOString();
      store.transition(admission.id, 'accepted', {
        arrId: row.arrId,
        acceptedAt,
        reconciliation: 'restart_after_history_write',
      });
    } else if (admission.state === 'dispatching') {
      store.transition(admission.id, 'uncertain', { reconciliation: 'restart_during_dispatch' });
    }
  }
}

function legacyHistoryMatch(admission, records, services, store, arrId) {
  const claimed = new Set(store.admissionsFor(admission.userId).map((row) => row.requestId));
  const matches = records.filter(
    (row) =>
      !claimed.has(row.id) &&
      row.arrId === arrId &&
      Date.parse(row.createdAt) >= Date.parse(admission.reservedAt) &&
      matchesAcceptedRequest(admission, row, services),
  );
  if (matches.length > 1)
    throw Object.assign(new Error('Multiple requests match this admission. Review the existing records.'), {
      statusCode: 409,
    });
  return matches[0];
}

module.exports = { recoverAdmissions, legacyHistoryMatch };
