const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WINDOWS = Object.freeze({
  hourly: { durationMs: 60 * 60 * 1000, setting: 'userRequestLimitHourly' },
  twelveHours: { durationMs: 12 * 60 * 60 * 1000, setting: 'userRequestLimit12Hours' },
  twentyFourHours: { durationMs: 24 * 60 * 60 * 1000, setting: 'userRequestLimit24Hours' },
});
const UNRESOLVED = new Set(['reserved', 'dispatching', 'uncertain']);
const LIMIT_MAX = 10000;

function quotaLimit(value, { allowInherit = false } = {}) {
  if (allowInherit && value === 'inherit') return 'inherit';
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > LIMIT_MAX)
    throw Object.assign(
      new Error(`Quota limits must be whole numbers from 0 to ${LIMIT_MAX}, or disabled.`),
      { statusCode: 400, code: 'QUOTA_LIMIT_INVALID' },
    );
  return number;
}

function policyFor(user, settings) {
  const owner = user?.role === 'owner',
    overrides = user?.quotaPolicy || {};
  const activeOverride = Object.prototype.hasOwnProperty.call(overrides, 'active');
  const active = owner
    ? { limit: null, source: 'owner_exempt' }
    : {
        limit: activeOverride
          ? Math.max(1, Math.min(20, Number(overrides.active) || 1))
          : Math.max(1, Math.min(20, Number(settings.userActiveRequestLimit) || 3)),
        source: activeOverride ? 'user' : 'global',
      };
  const windows = {};
  for (const [name, definition] of Object.entries(WINDOWS)) {
    const overridden = Object.prototype.hasOwnProperty.call(overrides, name);
    windows[name] = {
      durationMs: definition.durationMs,
      limit: owner ? null : quotaLimit(overridden ? overrides[name] : settings[definition.setting]),
      source: owner ? 'owner_exempt' : overridden ? 'user' : 'global',
    };
  }
  return { ownerExempt: owner, active, windows };
}

function defaultState(at = Date.now()) {
  return {
    version: 1,
    trackingStartedAt: new Date(at).toISOString(),
    admissions: [],
    grants: [],
    allowanceRequests: [],
  };
}
function invalidState(message, cause) {
  return Object.assign(new Error(message), { statusCode: 503, code: 'QUOTA_STATE_INVALID', cause });
}
function normalizeState(value, { strict = false } = {}) {
  const validObject = value && typeof value === 'object' && !Array.isArray(value);
  if (strict && !validObject) throw invalidState('The quota ledger is not a JSON object.');
  const state = validObject ? value : defaultState();
  if (strict && state.version !== 1) throw invalidState('The quota ledger version is unsupported.');
  if (
    strict &&
    (!Array.isArray(state.admissions) ||
      !Array.isArray(state.grants) ||
      !Array.isArray(state.allowanceRequests))
  )
    throw invalidState('The quota ledger has an invalid shape.');
  const trackingStartedAt = state.trackingStartedAt || new Date().toISOString();
  if (strict && !Number.isFinite(Date.parse(trackingStartedAt)))
    throw invalidState('The quota ledger tracking timestamp is invalid.');
  if (
    strict &&
    state.admissions.some(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        !entry.id ||
        !entry.operationId ||
        !entry.userId ||
        !Number.isInteger(Number(entry.cost)) ||
        Number(entry.cost) < 0 ||
        !Array.isArray(entry.identities) ||
        !['reserved', 'dispatching', 'uncertain', 'accepted', 'released'].includes(entry.state),
    )
  )
    throw invalidState('The quota ledger contains an invalid admission.');
  if (
    strict &&
    state.grants.some(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        !entry.id ||
        !entry.userId ||
        !Number.isInteger(Number(entry.totalItems)) ||
        Number(entry.totalItems) < 0 ||
        !Number.isInteger(Number(entry.remainingItems)) ||
        Number(entry.remainingItems) < 0 ||
        Number(entry.remainingItems) > Number(entry.totalItems) ||
        !Array.isArray(entry.windows),
    )
  )
    throw invalidState('The quota ledger contains an invalid grant.');
  if (
    strict &&
    state.allowanceRequests.some(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        !entry.id ||
        !entry.userId ||
        !Number.isInteger(Number(entry.requestedItems)) ||
        Number(entry.requestedItems) < 1 ||
        !['pending', 'approved', 'partially_approved', 'denied'].includes(entry.state),
    )
  )
    throw invalidState('The quota ledger contains an invalid allowance request.');
  return {
    version: 1,
    trackingStartedAt,
    admissions: Array.isArray(state.admissions) ? state.admissions : [],
    grants: Array.isArray(state.grants) ? state.grants : [],
    allowanceRequests: Array.isArray(state.allowanceRequests) ? state.allowanceRequests : [],
  };
}

function createQuotaStore({ file, now = () => Date.now(), id = () => crypto.randomUUID() }) {
  let seen = false;
  function load() {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT' && !seen) {
        let existing;
        try {
          existing = fs.lstatSync(file, { throwIfNoEntry: false });
        } catch (cause) {
          throw invalidState('The quota ledger could not be read.', cause);
        }
        if (!existing) {
          const state = defaultState(now());
          save(state);
          return state;
        }
      }
      throw invalidState('The quota ledger could not be read.', error);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw invalidState('The quota ledger is not valid JSON.', error);
    }
    const state = normalizeState(parsed, { strict: true });
    seen = true;
    return state;
  }
  function save(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(normalizeState(state), null, 2), { mode: 0o600 });
    fs.renameSync(temporary, file);
    seen = true;
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
  }
  function admissionIncluded(admission, window, at) {
    if (UNRESOLVED.has(admission.state)) return true;
    if (admission.state !== 'accepted') return false;
    const chargedAt = Date.parse(admission.acceptedAt || admission.reservedAt || '');
    return Number.isFinite(chargedAt) && chargedAt > at - WINDOWS[window].durationMs;
  }
  function summary(userId, policy, activeUsed = 0, at = now()) {
    const state = load(),
      windows = {};
    for (const [name, definition] of Object.entries(WINDOWS)) {
      const relevant = state.admissions.filter(
        (entry) => entry.userId === userId && admissionIncluded(entry, name, at),
      );
      const gross = relevant.reduce((sum, entry) => sum + Number(entry.cost || 0), 0);
      const covered = relevant.reduce(
        (sum, entry) =>
          sum + Math.min(Number(entry.cost || 0), Math.max(0, Number(entry.coverage?.[name] || 0))),
        0,
      );
      const used = Math.max(0, gross - covered),
        limit = policy.windows[name].limit;
      const expiries = relevant
        .filter((entry) => entry.state === 'accepted')
        .map((entry) => Date.parse(entry.acceptedAt || entry.reservedAt) + definition.durationMs)
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      windows[name] = {
        used,
        grantCovered: covered,
        remaining: limit === null ? null : Math.max(0, limit - used),
        resetAt: expiries.length ? new Date(expiries[0]).toISOString() : null,
      };
    }
    const activeLimit = policy.active.limit;
    return {
      trackingStartedAt: state.trackingStartedAt,
      active: {
        used: activeUsed,
        remaining: activeLimit === null ? null : Math.max(0, activeLimit - activeUsed),
      },
      windows,
    };
  }
  function activeGrants(state, userId, at) {
    return state.grants.filter(
      (grant) =>
        grant.userId === userId &&
        !grant.revokedAt &&
        Date.parse(grant.expiresAt) > at &&
        Number(grant.remainingItems) > 0,
    );
  }
  function quote(userId, policy, cost, activeUsed = 0, at = now(), state = load()) {
    const usage = summaryFromState(state, userId, policy, activeUsed, at),
      deficits = {},
      blockedWindows = [];
    for (const name of Object.keys(WINDOWS)) {
      const limit = policy.windows[name].limit;
      deficits[name] =
        limit === null ? 0 : Math.max(0, Math.min(cost, usage.windows[name].used + cost - limit));
      if (deficits[name] > 0) blockedWindows.push(name);
    }
    const grants = activeGrants(state, userId, at);
    const candidates = grants.filter((grant) => blockedWindows.every((name) => grant.windows.includes(name)));
    const requiredGrantItems = blockedWindows.length
      ? Math.max(...blockedWindows.map((name) => deficits[name]))
      : 0;
    const grantCapacity = candidates.reduce((sum, entry) => sum + Number(entry.remainingItems || 0), 0);
    return {
      allowed: policy.ownerExempt || !blockedWindows.length || grantCapacity >= requiredGrantItems,
      usage,
      deficits,
      blockedWindows,
      requiredGrantItems,
      grants: candidates,
      grantCapacity,
    };
  }
  function summaryFromState(state, userId, policy, activeUsed, at) {
    const windows = {};
    for (const [name, definition] of Object.entries(WINDOWS)) {
      const relevant = state.admissions.filter(
        (entry) => entry.userId === userId && admissionIncluded(entry, name, at),
      );
      const gross = relevant.reduce((sum, entry) => sum + Number(entry.cost || 0), 0);
      const covered = relevant.reduce(
        (sum, entry) =>
          sum + Math.min(Number(entry.cost || 0), Math.max(0, Number(entry.coverage?.[name] || 0))),
        0,
      );
      const used = Math.max(0, gross - covered),
        limit = policy.windows[name].limit;
      const expiries = relevant
        .filter((entry) => entry.state === 'accepted')
        .map((entry) => Date.parse(entry.acceptedAt || entry.reservedAt) + definition.durationMs)
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      windows[name] = {
        used,
        grantCovered: covered,
        remaining: limit === null ? null : Math.max(0, limit - used),
        resetAt: expiries.length ? new Date(expiries[0]).toISOString() : null,
      };
    }
    const activeLimit = policy.active.limit;
    return {
      trackingStartedAt: state.trackingStartedAt,
      active: {
        used: activeUsed,
        remaining: activeLimit === null ? null : Math.max(0, activeLimit - activeUsed),
      },
      windows,
    };
  }
  function reserve({
    operationId,
    userId,
    policy,
    cost,
    identities,
    activeUsed = 0,
    requestId = null,
    metadata = {},
    activeRequestIds,
    retiredRequestIds = [],
  }) {
    const state = load(),
      existing = state.admissions.find(
        (entry) => entry.userId === userId && entry.operationId === operationId,
      );
    if (existing)
      return {
        ok: true,
        idempotent: true,
        admission: existing,
        quote: quote(userId, policy, cost, activeUsed, now(), state),
      };
    const retired = new Set(retiredRequestIds);
    const active = activeRequestIds && new Set(activeRequestIds);
    const identitySet = new Set(identities || []);
    const duplicate = state.admissions.find((entry) => {
      if (entry.userId !== userId) return false;
      const live = active ? active.has(entry.requestId) : !retired.has(entry.requestId);
      if (!UNRESOLVED.has(entry.state) && !(entry.state === 'accepted' && live)) return false;
      return entry.identities.some((identity) => identitySet.has(identity));
    });
    if (duplicate && identitySet.size && duplicate.identities.every((identity) => identitySet.has(identity)))
      return {
        ok: true,
        idempotent: true,
        duplicate: true,
        admission: duplicate,
        quote: quote(userId, policy, cost, activeUsed, now(), state),
      };
    const at = now(),
      evaluated = quote(userId, policy, cost, activeUsed, at, state);
    if (!evaluated.allowed) return { ok: false, quote: evaluated };
    const coverage = {},
      grantAllocations = [];
    for (const name of Object.keys(WINDOWS))
      coverage[name] = evaluated.requiredGrantItems ? evaluated.deficits[name] : 0;
    let needed = evaluated.requiredGrantItems;
    for (const grant of evaluated.grants || []) {
      if (needed <= 0) break;
      const units = Math.min(needed, Number(grant.remainingItems || 0));
      if (!units) continue;
      grant.remainingItems -= units;
      grant.consumedItems = Number(grant.consumedItems || 0) + units;
      grant.revision = Number(grant.revision || 1) + 1;
      grantAllocations.push({ grantId: grant.id, units });
      needed -= units;
    }
    const admission = {
      id: id(),
      operationId,
      userId,
      requestId,
      cost,
      identities: [...identitySet],
      state: 'reserved',
      reservedAt: new Date(at).toISOString(),
      coverage,
      grantAllocations,
      grantId: grantAllocations[0]?.grantId || null,
      grantUnits: evaluated.requiredGrantItems,
      metadata,
    };
    state.admissions.push(admission);
    save(state);
    return { ok: true, admission, quote: evaluated };
  }
  function transition(admissionId, next, detail = {}) {
    const state = load(),
      admission = state.admissions.find((entry) => entry.id === admissionId);
    if (!admission)
      throw Object.assign(new Error('Quota admission not found.'), {
        statusCode: 404,
        code: 'QUOTA_ADMISSION_NOT_FOUND',
      });
    if (admission.state === next) {
      if (Object.keys(detail).length) {
        Object.assign(admission, detail);
        save(state);
      }
      return admission;
    }
    if (next === 'released' && admission.state !== 'accepted' && admission.grantUnits) {
      const allocations = admission.grantAllocations?.length
        ? admission.grantAllocations
        : [{ grantId: admission.grantId, units: admission.grantUnits }];
      for (const allocation of allocations) {
        const grant = state.grants.find((entry) => entry.id === allocation.grantId);
        if (grant) {
          grant.remainingItems = Math.min(
            grant.totalItems,
            Number(grant.remainingItems || 0) + allocation.units,
          );
          grant.consumedItems = Math.max(0, Number(grant.consumedItems || 0) - allocation.units);
          grant.revision = Number(grant.revision || 1) + 1;
        }
      }
    }
    admission.state = next;
    Object.assign(admission, detail);
    if (next === 'accepted' && !admission.acceptedAt) admission.acceptedAt = new Date(now()).toISOString();
    if (next === 'released' && !admission.releasedAt) admission.releasedAt = new Date(now()).toISOString();
    save(state);
    return admission;
  }
  function requestAllowance({ userId, requestedItems, reason, requestId = null, windows = [] }) {
    const state = load(),
      at = now(),
      compatible = state.allowanceRequests.find(
        (entry) =>
          entry.userId === userId &&
          entry.state === 'pending' &&
          (requestId ? entry.requestId === requestId : !entry.requestId),
      );
    if (compatible) return { created: false, request: compatible };
    const request = {
      id: id(),
      userId,
      requestedItems,
      approvedItems: 0,
      reason,
      windows: [...new Set(windows.filter((name) => WINDOWS[name]))],
      requestId,
      state: 'pending',
      revision: 1,
      createdAt: new Date(at).toISOString(),
      decidedAt: null,
      expiresAt: null,
      delivery: { owner: 'queued', user: 'not_required' },
    };
    state.allowanceRequests.push(request);
    save(state);
    return { created: true, request };
  }
  function decideAllowance({
    requestId,
    ownerId,
    revision,
    decision,
    approvedItems = 0,
    windows,
    expiresAt,
    signature,
  }) {
    const state = load(),
      request = state.allowanceRequests.find((entry) => entry.id === requestId);
    if (!request)
      throw Object.assign(new Error('Allowance request not found.'), {
        statusCode: 404,
        code: 'ALLOWANCE_NOT_FOUND',
      });
    if (request.state !== 'pending') {
      if (request.decisionSignature === signature)
        return {
          idempotent: true,
          request,
          grant: request.grantId ? state.grants.find((entry) => entry.id === request.grantId) : null,
        };
      throw Object.assign(new Error('This allowance request was already decided.'), {
        statusCode: 409,
        code: 'ALLOWANCE_ALREADY_DECIDED',
      });
    }
    if (Number(revision) !== Number(request.revision))
      throw Object.assign(new Error('This allowance request changed. Refresh and review it again.'), {
        statusCode: 409,
        code: 'ALLOWANCE_REVISION_STALE',
      });
    const requestedApproval = Number(approvedItems);
    if (
      decision === 'approve' &&
      (!Number.isInteger(requestedApproval) ||
        requestedApproval < 1 ||
        requestedApproval > request.requestedItems)
    )
      throw Object.assign(
        new Error(`Approve a whole number from 1 to ${request.requestedItems}, or deny the request.`),
        { statusCode: 400, code: 'ALLOWANCE_APPROVAL_INVALID' },
      );
    const amount = decision === 'approve' ? requestedApproval : 0;
    let grant = null;
    if (amount > 0) {
      const at = now(),
        expiry = Date.parse(expiresAt);
      if (!Number.isFinite(expiry) || expiry <= at || expiry > at + 30 * 24 * 60 * 60 * 1000)
        throw Object.assign(new Error('Choose a grant expiry within the next 30 days.'), {
          statusCode: 400,
          code: 'ALLOWANCE_EXPIRY_INVALID',
        });
      const scoped = [...new Set((windows || request.windows).filter((name) => WINDOWS[name]))];
      if (!scoped.length)
        throw Object.assign(new Error('Choose at least one quota window.'), {
          statusCode: 400,
          code: 'ALLOWANCE_WINDOWS_REQUIRED',
        });
      grant = {
        id: id(),
        userId: request.userId,
        allowanceRequestId: request.id,
        totalItems: amount,
        remainingItems: amount,
        consumedItems: 0,
        windows: scoped,
        createdAt: new Date(at).toISOString(),
        expiresAt: new Date(expiry).toISOString(),
        createdBy: ownerId,
        revision: 1,
      };
      state.grants.push(grant);
      request.grantId = grant.id;
    }
    request.approvedItems = amount;
    request.state =
      amount === 0 ? 'denied' : amount < request.requestedItems ? 'partially_approved' : 'approved';
    request.decidedAt = new Date(now()).toISOString();
    request.decidedBy = ownerId;
    request.expiresAt = grant?.expiresAt || null;
    request.revision += 1;
    request.decisionSignature = signature;
    request.delivery = { owner: 'queued', user: 'queued' };
    save(state);
    return { idempotent: false, request, grant };
  }
  function listAllowanceRequests() {
    return load().allowanceRequests;
  }
  function getAllowanceRequest(requestId) {
    return load().allowanceRequests.find((entry) => entry.id === requestId) || null;
  }
  function markDelivery(requestId, audience, status) {
    const state = load(),
      request = state.allowanceRequests.find((entry) => entry.id === requestId);
    if (!request) return null;
    request.delivery = { ...(request.delivery || {}), [audience]: status };
    save(state);
    return request;
  }
  function admissionsFor(userId) {
    return load().admissions.filter((entry) => !userId || entry.userId === userId);
  }
  function admissionForOperation(operationId, userId) {
    return (
      load().admissions.find(
        (entry) => entry.operationId === operationId && (!userId || entry.userId === userId),
      ) || null
    );
  }
  function admissionById(admissionId) {
    return load().admissions.find((entry) => entry.id === admissionId) || null;
  }
  return {
    load,
    save,
    summary,
    quote,
    reserve,
    transition,
    requestAllowance,
    decideAllowance,
    listAllowanceRequests,
    getAllowanceRequest,
    markDelivery,
    admissionsFor,
    admissionForOperation,
    admissionById,
  };
}

module.exports = { WINDOWS, quotaLimit, policyFor, createQuotaStore };
