'use strict';
const crypto = require('node:crypto');
const { policyFor: quotaPolicyFor } = require('./request-quotas');
function createAdmission({
  services,
  loadRequests,
  writeRequests,
  saveRequest,
  saveAdmissionRequest,
  requestHistory,
  diskStatus,
  quotaStore,
  withRequestAdmission,
  episodeQuotaPlan,
  quotaPlanSignature,
  reconcileQuotaAdmission,
  createRequest,
  audit,
  settings,
}) {
  function requestActiveCount(history, userId) {
    return history.filter(
      (x) =>
        x.requestedBy === userId &&
        !x.completedAt &&
        !['available', 'failed', 'error', 'stale', 'pending_approval'].includes(
          String(x.displayStatus || x.status),
        ),
    ).length;
  }
  async function quotaStatus(user, history = null) {
    const records = history || (await requestHistory()),
      policy = quotaPolicyFor(user, settings()),
      usage = quotaStore.summary(user.id, policy, requestActiveCount(records, user.id));
    return {
      policy,
      usage,
      pendingAllowanceRequest:
        quotaStore
          .listAllowanceRequests()
          .filter((item) => item.userId === user.id && item.state === 'pending')
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] || null,
    };
  }
  async function requestPolicyFor(user, { ownerApproved = false, ignoreRequestId = null } = {}) {
    if (user?.role === 'owner') return { startNow: true, active: 0 };
    const disk = await diskStatus();
    if (settings().pauseRequestsWhenStorageLow !== false && disk.low)
      return {
        startNow: false,
        reason: 'storage_low',
        message:
          'Storage is currently limited, so your request is waiting for the system administrator; no request was sent to Sonarr or Radarr.',
      };
    if (settings().userAutoApprove === false && !ownerApproved)
      return {
        startNow: false,
        reason: 'approval_required',
        message: 'Your request is waiting for the system administrator.',
      };
    const history = (await requestHistory()).filter((record) => record.id !== ignoreRequestId),
      policy = quotaPolicyFor(user, settings()),
      active = requestActiveCount(history, user.id);
    if (active >= policy.active.limit)
      return {
        startNow: false,
        reason: 'allotment_reached',
        message: `You already have ${active} active request${active === 1 ? '' : 's'}. This request is waiting for the system administrator.`,
        active,
        history,
      };
    return { startNow: true, remaining: Math.max(0, policy.active.limit - active - 1), active, history };
  }
  function requestRecordItem(item) {
    return {
      title: item.title,
      kind: item.kind,
      serviceId: item.serviceId,
      year: item.year,
      tvdbId: item.tvdbId,
      tmdbId: item.tmdbId,
      seasons: item.seasons || [],
      allSeasons: item.allSeasons === true,
      seasonNumber: item.seasonNumber ?? null,
      seasonTitle: item.seasonTitle || null,
      arrId: item.arrId || null,
    };
  }
  function queuePendingRequest(item, user, policy) {
    const records = loadRequests(),
      existing = records.find(
        (record) =>
          record.requestedBy === user.id &&
          record.status === 'pending_approval' &&
          record.service === (services[item.serviceId]?.label || item.service) &&
          sameRequestIdentity(record, item) &&
          Number(record.requestedSeason ?? -1) === Number(item.seasonNumber ?? -1),
      );
    if (existing) {
      existing.holdReason = policy.reason;
      existing.quota = policy.quota || existing.quota || null;
      writeRequests(records);
      return {
        ok: true,
        accepted: false,
        pendingApproval: true,
        requestId: existing.id,
        title: item.title,
        message: policy.message,
        holdReason: existing.holdReason,
        quota: existing.quota || null,
        allowanceRequestHref: policy.reason === 'quota_reached' ? '#/requests' : null,
        deduplicated: true,
      };
    }
    const record = {
      id: crypto.randomUUID(),
      title: item.title,
      service: services[item.serviceId]?.label || item.service,
      createdAt: new Date().toISOString(),
      status: 'pending_approval',
      displayStatus: 'pending_approval',
      allSeasons: item.allSeasons === true,
      requestedSeason: item.seasonNumber ?? null,
      requestedBy: user.id,
      requestedByName: user.displayName || user.username,
      holdReason: policy.reason,
      quota: policy.quota || null,
      requestItem: requestRecordItem(item),
    };
    saveRequest(record);
    return {
      ok: true,
      accepted: false,
      pendingApproval: true,
      requestId: record.id,
      title: item.title,
      message: policy.message,
      holdReason: policy.reason,
      quota: policy.quota || null,
      allowanceRequestHref: policy.reason === 'quota_reached' ? '#/requests' : null,
    };
  }
  function sameRequestIdentity(record, item) {
    const key = item.kind === 'movie' ? 'tmdbId' : 'tvdbId',
      identity = record[key] || record.requestItem?.[key];
    if (identity && item[key]) return Number(identity) === Number(item[key]);
    return Boolean(record.arrId && item.arrId && Number(record.arrId) === Number(item.arrId));
  }
  function duplicateRequest(item, user, ignoreRequestId = null) {
    const service = services[item.serviceId];
    return loadRequests().find(
      (record) =>
        record.id !== ignoreRequestId &&
        record.requestedBy === user.id &&
        record.service === service?.label &&
        sameRequestIdentity(record, item) &&
        !record.completedAt &&
        Number(record.requestedSeason ?? -1) === Number(item.seasonNumber ?? -1) &&
        !['available', 'failed', 'error', 'stale'].includes(String(record.displayStatus || record.status)),
    );
  }
  async function submitRequest(req, item, user, auditAction = 'request_submitted', options = {}) {
    return withRequestAdmission(user.id, item, async () => {
      const admissionPolicy = await requestPolicyFor(user, {
        ownerApproved: options.ownerApproved,
        ignoreRequestId: options.ignoreRequestId,
      });
      if (!admissionPolicy.startNow) {
        const pending = queuePendingRequest(item, user, admissionPolicy);
        audit(req, 'request_held', { title: item.title, userId: user.id, reason: admissionPolicy.reason });
        return pending;
      }
      let operationId = String(
        options.operationId || req.headers['x-idempotency-key'] || crypto.randomUUID(),
      ).slice(0, 160);
      if (options.ignoreRequestId) {
        const attempts = quotaStore
          .admissionsFor(user.id)
          .filter((row) => row.requestId === options.ignoreRequestId);
        const held = attempts.find((row) => ['reserved', 'dispatching', 'uncertain'].includes(row.state));
        if (held) operationId = held.operationId;
        else if (attempts.some((row) => row.state === 'released')) operationId += ':' + attempts.length;
      }
      const priorAdmission = quotaStore.admissionForOperation(operationId, user.id);
      if (priorAdmission && options.ignoreRequestId && priorAdmission.requestId !== options.ignoreRequestId)
        throw Object.assign(new Error('This approval does not match the original request.'), {
          statusCode: 409,
        });
      if (priorAdmission) {
        const reconciliation = await reconcileQuotaAdmission(priorAdmission),
          accepted = reconciliation.state === 'accepted';
        audit(req, 'quota_admission_reconciled', {
          quotaAdmissionId: priorAdmission.id,
          userId: user.id,
          result: reconciliation.state,
        });
        return {
          ok: true,
          accepted,
          alreadyRequested: accepted,
          retryable: reconciliation.state === 'released',
          reconciliationRequired: !accepted && reconciliation.state !== 'released',
          processing: !accepted && reconciliation.state !== 'released',
          title: item.title,
          requestId: reconciliation.admission?.requestId || null,
          message: reconciliation.guidance,
        };
      }
      if (item.kind === 'series' && item.tvdbId) {
        const held = quotaStore
          .load()
          .admissions.find(
            ({ state, metadata }) =>
              ['dispatching', 'uncertain'].includes(state) &&
              metadata?.service === 'sonarr' &&
              Number(metadata.tvdbId) === Number(item.tvdbId) &&
              (metadata.allSeasons ||
                item.allSeasons ||
                Number(metadata.seasonNumber) === Number(item.seasonNumber)),
          );
        if (held)
          return {
            ok: true,
            accepted: false,
            reconciliationRequired: true,
            title: item.title,
            message: 'This series needs administrator review before another search can start.',
          };
      }
      const duplicate = duplicateRequest(item, user, options.ignoreRequestId);
      if (duplicate)
        return {
          ok: true,
          accepted: true,
          alreadyRequested: true,
          title: item.title,
          service: duplicate.service,
          requestId: duplicate.id,
          message: 'This title is already in your requests.',
        };
      let plan;
      try {
        plan = await episodeQuotaPlan(item);
      } catch (error) {
        const pending = queuePendingRequest(item, user, {
          reason: 'quota_scope_unknown',
          message: error.message,
          quota: { cost: null, blockedWindows: [] },
        });
        audit(req, 'request_held', { title: item.title, userId: user.id, reason: 'quota_scope_unknown' });
        return pending;
      }
      if (options.expectedScope && quotaPlanSignature(plan) !== options.expectedScope)
        throw Object.assign(
          new Error('The missing episodes changed. Open the request again to review the new total.'),
          { statusCode: 409, code: 'REQUEST_SCOPE_CHANGED' },
        );
      if (plan.cost === 0)
        return {
          ok: true,
          accepted: false,
          alreadyAvailable: true,
          title: item.title,
          message: 'Nothing new needs downloading. Existing files and active downloads were skipped.',
        };
      const policy = quotaPolicyFor(user, settings()),
        reservePolicy = options.quotaOverride ? { ...policy, ownerExempt: true } : policy;
      const history = loadRequests();
      if (
        options.ignoreRequestId &&
        !history.some(
          (row) =>
            row.id === options.ignoreRequestId &&
            row.requestedBy === user.id &&
            row.status === 'pending_approval',
        )
      )
        throw Object.assign(new Error('This request is no longer pending.'), { statusCode: 409 });
      const activeRequestIds = history
        .filter(
          (row) =>
            !row.completedAt &&
            !['available', 'failed', 'error', 'stale'].includes(String(row.displayStatus || row.status)),
        )
        .map((row) => row.id);
      const reservation = quotaStore.reserve({
        activeRequestIds,
        operationId,
        userId: user.id,
        policy: reservePolicy,
        cost: plan.cost,
        identities: plan.identities,
        activeUsed: admissionPolicy.active,
        requestId: options.ignoreRequestId || crypto.randomUUID(),
        metadata: {
          title: item.title,
          service: item.serviceId,
          allSeasons: item.allSeasons === true,
          seasonNumber: item.seasonNumber ?? null,
          tmdbId: item.tmdbId || null,
          tvdbId: item.tvdbId || null,
          arrId: item.arrId || null,
          existing: Boolean(plan.existing),
          searchRequired: Boolean(plan.existing) || item.kind === 'series',
          ownerOverride: Boolean(options.quotaOverride),
        },
      });
      if (!reservation.ok) {
        const quota = {
            cost: plan.cost,
            blockedWindows: reservation.quote.blockedWindows,
            usage: reservation.quote.usage,
          },
          pending = queuePendingRequest(item, user, {
            reason: 'quota_reached',
            message: `This request needs ${plan.cost} item${plan.cost === 1 ? '' : 's'} of allowance before it can start.`,
            quota,
          });
        audit(req, 'request_held', { title: item.title, userId: user.id, reason: 'quota_reached' });
        return pending;
      }
      if (reservation.duplicate) {
        const accepted = reservation.admission.state === 'accepted';
        return {
          ok: true,
          accepted,
          alreadyRequested: accepted,
          reconciliationRequired: !accepted,
          title: item.title,
          requestId: reservation.admission.requestId || null,
          message: accepted
            ? 'This media is already covered by an admitted request.'
            : 'An earlier request needs administrator review; no second search was sent.',
        };
      }
      if (reservation.idempotent) {
        const accepted = reservation.admission.state === 'accepted';
        return {
          ok: true,
          accepted,
          alreadyRequested: accepted,
          processing:
            !accepted && ['reserved', 'dispatching', 'uncertain'].includes(reservation.admission.state),
          reconciliationRequired: !accepted,
          title: item.title,
          requestId: reservation.admission.requestId || null,
          message: accepted
            ? 'This request was already accepted.'
            : 'The earlier request attempt is awaiting reconciliation; no second request was sent.',
        };
      }
      quotaStore.transition(reservation.admission.id, 'dispatching');
      plan.admissionId = reservation.admission.id;
      plan.requestId = reservation.admission.requestId;
      plan.metadata = reservation.admission.metadata;
      try {
        const result = await createRequest(item, user, options.ignoreRequestId, plan);
        quotaStore.transition(reservation.admission.id, 'accepted', {
          arrId: result.arrId || null,
          requestId: result.requestId || options.ignoreRequestId || null,
        });
        audit(req, auditAction, {
          title: item.title,
          service: item.serviceId,
          userId: user.id,
          quotaCost: plan.cost,
          quotaAdmissionId: reservation.admission.id,
          ownerOverride: Boolean(options.quotaOverride),
        });
        return { ...result, quotaCost: plan.cost };
      } catch (error) {
        const requestId = reservation.admission.requestId || crypto.randomUUID();
        quotaStore.transition(reservation.admission.id, error.quotaRelease ? 'released' : 'uncertain', {
          errorCode: error.code || 'ARR_REQUEST_FAILED',
          ...(!error.quotaRelease ? { requestId } : {}),
        });
        if (
          !error.quotaRelease &&
          !loadRequests().some((row) => row.id === requestId && row.status !== 'pending_approval')
        )
          saveAdmissionRequest({
            id: requestId,
            title: item.title,
            tmdbId: item.tmdbId || null,
            tvdbId: item.tvdbId || null,
            service: services[item.serviceId].label,
            arrId: plan.existing?.id || plan.metadata.arrId || null,
            requestedBy: user.id,
            requestedByName: user.displayName || user.username,
            requestedSeason: item.seasonNumber ?? null,
            episodeIds: plan.episodeIds || [],
            status: 'failed',
            reconciliationRequired: true,
            failureReason: plan.metadata.episodeLookupPending
              ? 'series_created_unmonitored'
              : 'search_unconfirmed',
          });
        throw error;
      }
    });
  }
  return { quotaStatus, sameRequestIdentity, duplicateRequest, submitRequest };
}
module.exports = { createAdmission };
