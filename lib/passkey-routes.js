'use strict';
function createPasskeyRoutes({
  webauthnConfig,
  passkeys,
  sessionFor,
  sessions,
  requireUser,
  limited,
  readBody,
  json,
  passkeyFlowCookie,
  cookieMap,
  loadUsers,
  newSession,
  audit,
  safeUser,
  passwordValid,
}) {
  function passkeyFailure(res, error, fallback, status = 400, extra = {}) {
    return json(
      res,
      Number(error?.statusCode) || status,
      { error: error?.message || fallback, code: error?.code || 'PASSKEY_FAILED' },
      extra,
    );
  }
  return async function passkeyRoute(req, res, pathname) {
    if (
      webauthnConfig.enabled &&
      pathname.startsWith('/api/passkeys') &&
      req.method !== 'GET' &&
      req.headers.origin !== webauthnConfig.origin
    ) {
      return json(res, 403, {
        error: 'Use the configured Provisionarr address for passkeys.',
        code: 'PASSKEY_ORIGIN_MISMATCH',
      });
    }
    if (pathname === '/api/passkeys/authenticate/options' && req.method === 'POST') {
      if (limited(req, 'passkey-login-options', 20, 15 * 60 * 1000))
        return json(res, 429, {
          error: 'Too many passkey attempts. Try again later.',
          code: 'PASSKEY_RATE_LIMITED',
        });
      try {
        const result = await passkeys.authenticationOptions();
        return json(
          res,
          200,
          { options: result.options },
          {
            'set-cookie': passkeyFlowCookie(
              result.flowToken,
              Math.floor(webauthnConfig.challengeTtlMs / 1000),
            ),
          },
        );
      } catch (error) {
        return passkeyFailure(res, error, 'Passkey sign-in is unavailable.');
      }
    }
    if (pathname === '/api/passkeys/authenticate/verify' && req.method === 'POST') {
      if (limited(req, 'passkey-login-verify', 20, 15 * 60 * 1000))
        return json(
          res,
          429,
          { error: 'Too many passkey attempts. Try again later.', code: 'PASSKEY_RATE_LIMITED' },
          { 'set-cookie': passkeyFlowCookie('', 0) },
        );
      try {
        const body = await readBody(req),
          flowToken = cookieMap(req).arr_passkey_flow,
          result = await passkeys.verifyAuthentication({
            flowToken,
            response: body.response,
            userExists: (id) => loadUsers().some((user) => user.id === id),
          }),
          user = loadUsers().find((item) => item.id === result.userId);
        if (!user)
          throw Object.assign(new Error('Passkey sign-in failed. Try again or use your password.'), {
            code: 'PASSKEY_AUTHENTICATION_FAILED',
            statusCode: 401,
          });
        const existing = sessionFor(req);
        if (existing) sessions.delete(existing.key);
        const session = newSession(req, user);
        audit(req, 'passkey_login', { userId: user.id, credentialRecordId: result.credential.recordId });
        return json(
          res,
          200,
          { ok: true, user: safeUser(user), csrf: session.csrf },
          { 'set-cookie': [session.cookie, passkeyFlowCookie('', 0)] },
        );
      } catch (error) {
        audit(req, 'passkey_login_failed', { reason: error?.code || 'PASSKEY_AUTHENTICATION_FAILED' });
        return passkeyFailure(res, error, 'Passkey sign-in failed. Try again or use your password.', 401, {
          'set-cookie': passkeyFlowCookie('', 0),
        });
      }
    }
    if (pathname === '/api/passkeys' && req.method === 'GET') {
      const s = requireUser(req, res);
      if (!s) return;
      try {
        return json(res, 200, { passkeys: passkeys.list(s.user.id) });
      } catch (error) {
        return passkeyFailure(res, error, 'Passkeys are unavailable.');
      }
    }
    if (pathname === '/api/passkeys/register/options' && req.method === 'POST') {
      const s = requireUser(req, res, true);
      if (!s) return;
      if (limited(req, 'passkey-register', 10, 15 * 60 * 1000))
        return json(res, 429, {
          error: 'Too many passkey attempts. Try again later.',
          code: 'PASSKEY_RATE_LIMITED',
        });
      await readBody(req, 2048);
      try {
        const result = await passkeys.registrationOptions({ user: s.user, sessionKey: s.key });
        audit(req, 'passkey_registration_started', { userId: s.user.id });
        return json(res, 200, result);
      } catch (error) {
        return passkeyFailure(res, error, 'Passkey setup could not start.');
      }
    }
    if (pathname === '/api/passkeys/register/verify' && req.method === 'POST') {
      const s = requireUser(req, res, true);
      if (!s) return;
      try {
        const body = await readBody(req),
          credential = await passkeys.verifyRegistration({
            challengeId: body.challengeId,
            user: s.user,
            sessionKey: s.key,
            response: body.response,
            name: body.name,
          });
        audit(req, 'passkey_registered', { userId: s.user.id, credentialRecordId: credential.recordId });
        return json(res, 201, { passkey: credential });
      } catch (error) {
        audit(req, 'passkey_registration_failed', {
          userId: s.user.id,
          reason: error?.code || 'PASSKEY_REGISTRATION_FAILED',
        });
        return passkeyFailure(res, error, 'Provisionarr could not add that passkey.');
      }
    }
    if (/^\/api\/passkeys\/[a-f0-9-]{36}$/.test(pathname) && req.method === 'PATCH') {
      const s = requireUser(req, res, true);
      if (!s) return;
      try {
        const body = await readBody(req, 2048),
          recordId = pathname.split('/').pop(),
          credential = passkeys.rename(s.user.id, recordId, body.name);
        audit(req, 'passkey_renamed', { userId: s.user.id, credentialRecordId: recordId });
        return json(res, 200, { passkey: credential });
      } catch (error) {
        return passkeyFailure(res, error, 'Passkey not found.');
      }
    }
    if (/^\/api\/passkeys\/[a-f0-9-]{36}$/.test(pathname) && req.method === 'DELETE') {
      const s = requireUser(req, res, true);
      if (!s) return;
      const body = await readBody(req, 2048);
      if (!passwordValid(String(body.currentPassword || ''), s.user))
        return json(res, 403, { error: 'Current password is incorrect.', code: 'FRESH_AUTH_REQUIRED' });
      try {
        const recordId = pathname.split('/').pop();
        passkeys.remove(s.user.id, recordId);
        audit(req, 'passkey_removed', { userId: s.user.id, credentialRecordId: recordId });
        return json(res, 200, { ok: true });
      } catch (error) {
        return passkeyFailure(res, error, 'Passkey not found.');
      }
    }
    return json(res, 405, { error: 'Method not allowed' });
  };
}
module.exports = { createPasskeyRoutes };
