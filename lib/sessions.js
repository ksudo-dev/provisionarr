'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { atomicWriteJson } = require('./persistence');
function createSessions({
  SESSION_FILE,
  SESSION_TTL_MS,
  SECURE_COOKIES,
  httpsPasskeys,
  webauthnConfig,
  passkeyHost,
  ACCESS_CODE,
  loadUsers,
  setBounded,
  MAP_LIMITS,
  json,
}) {
  function cookieMap(req) {
    const result = Object.create(null);
    for (const entry of (req.headers.cookie || '')
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean)) {
      const i = entry.indexOf('=');
      if (i <= 0) continue;
      try {
        result[decodeURIComponent(entry.slice(0, i))] = decodeURIComponent(entry.slice(i + 1));
      } catch {}
    }
    return result;
  }
  function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
    return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
  }
  function passwordValid(password, record) {
    try {
      const actual = Buffer.from(passwordHash(password, record.salt).hash, 'hex'),
        expected = Buffer.from(record.hash, 'hex');
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }
  function sessionCookie(req, value, maxAge) {
    // Keep explicitly enabled LAN password access separate from HTTPS session cookies.
    const secure =
      SECURE_COOKIES ||
      (httpsPasskeys && (req.headers.origin === webauthnConfig.origin || req.headers.host === passkeyHost));
    return `arr_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }
  function passkeyFlowCookie(value, maxAge) {
    return `arr_passkey_flow=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${SECURE_COOKIES || httpsPasskeys ? '; Secure' : ''}`;
  }
  function sessionKey(token = '') {
    return token ? crypto.createHash('sha256').update(token).digest('hex') : '';
  }
  let sessionFileSeen = false;
  function readSessionEntries() {
    try {
      const entries = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
      if (
        !Array.isArray(entries) ||
        !entries.every(
          (entry) =>
            Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === 'string' &&
            /^[a-f0-9]{64}$/.test(entry[0]) &&
            entry[1] &&
            typeof entry[1] === 'object' &&
            typeof entry[1].userId === 'string' &&
            entry[1].userId &&
            typeof entry[1].csrf === 'string' &&
            entry[1].csrf &&
            Number.isFinite(entry[1].expires),
        )
      )
        throw new Error('Invalid session storage');
      sessionFileSeen = true;
      return entries;
    } catch (error) {
      if (error.code === 'ENOENT' && !sessionFileSeen) {
        try {
          if (!fs.lstatSync(SESSION_FILE, { throwIfNoEntry: false })) return [];
        } catch {}
      }
      throw Object.assign(new Error('Session storage is unavailable.'), {
        statusCode: 503,
        code: 'SESSION_STORE_INVALID',
      });
    }
  }
  const sessions = new Map(readSessionEntries().filter(([, value]) => value.expires > Date.now()));
  function writeSessions(entries) {
    readSessionEntries();
    atomicWriteJson(SESSION_FILE, entries);
    sessionFileSeen = true;
  }
  function saveSessions() {
    try {
      writeSessions([...sessions]);
      return true;
    } catch (error) {
      console.error('Session persistence failed', error.code);
      return false;
    }
  }
  function revokeSessions(matches) {
    const remaining = new Map([...sessions].filter(([key, session]) => !matches(session, key)));
    try {
      writeSessions([...remaining]);
    } catch {
      throw Object.assign(new Error('Session changes could not be saved. Please try again.'), {
        statusCode: 503,
        code: 'SESSION_WRITE_FAILED',
      });
    }
    for (const key of sessions.keys()) if (!remaining.has(key)) sessions.delete(key);
  }
  function newSession(req, user) {
    const token = crypto.randomBytes(32).toString('base64url'),
      csrf = crypto.randomBytes(24).toString('base64url'),
      previous = new Map(sessions);
    setBounded(
      sessions,
      sessionKey(token),
      {
        csrf,
        userId: user?.id || 'owner',
        role: user?.role || 'owner',
        expires: Date.now() + SESSION_TTL_MS,
      },
      MAP_LIMITS.sessions,
    );
    if (!saveSessions()) {
      sessions.clear();
      for (const [key, value] of previous) sessions.set(key, value);
      throw Object.assign(new Error('Session changes could not be saved. Please try again.'), {
        statusCode: 503,
        code: 'SESSION_WRITE_FAILED',
      });
    }
    return { token, csrf, cookie: sessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)) };
  }
  function sessionFor(req) {
    const token = cookieMap(req).arr_session,
      key = sessionKey(token),
      s = key && sessions.get(key);
    if (!s || s.expires < Date.now()) {
      if (key && sessions.delete(key)) saveSessions();
      return null;
    }
    const user = loadUsers().find((x) => x.id === s.userId);
    return user ? { ...s, role: user.role, token, key, user } : null;
  }
  function requireUser(req, res, csrf = false) {
    const s = sessionFor(req);
    if (!s) {
      json(res, 401, { error: 'Sign in required', code: 'LOGIN_REQUIRED' });
      return null;
    }
    if (csrf && req.headers['x-csrf-token'] !== s.csrf) {
      json(res, 403, { error: 'Security token expired. Refresh and try again.', code: 'CSRF_INVALID' });
      return null;
    }
    return s;
  }
  function requireAdmin(req, res, csrf = false) {
    const s = requireUser(req, res, csrf);
    if (!s) return null;
    if (s.role !== 'owner') {
      json(res, 403, { error: 'Owner access required', code: 'OWNER_REQUIRED' });
      return null;
    }
    return s;
  }
  function authorized(req) {
    if (!ACCESS_CODE) return true;
    const cookies = cookieMap(req);
    return (
      req.headers['x-provisionarr-code'] === ACCESS_CODE ||
      req.headers['x-arr-home-code'] === ACCESS_CODE ||
      cookies.provisionarr_access === ACCESS_CODE ||
      cookies.arr_home === ACCESS_CODE
    );
  }

  return {
    sessions,
    sessionFor,
    sessionKey,
    requireUser,
    requireAdmin,
    authorized,
    saveSessions,
    revokeSessions,
    newSession,
    cookieMap,
    sessionCookie,
    passkeyFlowCookie,
    passwordHash,
    passwordValid,
  };
}

module.exports = { createSessions };
