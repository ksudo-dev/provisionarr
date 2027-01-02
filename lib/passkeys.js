const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} = require('@simplewebauthn/server');

const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 2000;
const ALLOWED_TRANSPORTS = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

function error(code, message, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function isLoopback(hostname = '') {
  const value = String(hostname)
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return value === 'localhost' || value === '::1' || (net.isIP(value) === 4 && value.startsWith('127.'));
}

function resolveWebAuthnConfig(environment = process.env, listenHost = '127.0.0.1') {
  const originValue = String(environment.PROVISIONARR_WEBAUTHN_ORIGIN || '').trim();
  const rpIdValue = String(environment.PROVISIONARR_WEBAUTHN_RP_ID || '')
    .trim()
    .toLowerCase();
  if (!originValue && !rpIdValue) return { enabled: false };
  if (!originValue || !rpIdValue)
    throw new Error('Passkeys require both PROVISIONARR_WEBAUTHN_ORIGIN and PROVISIONARR_WEBAUTHN_RP_ID.');

  let origin;
  try {
    origin = new URL(originValue);
  } catch {
    throw new Error('PROVISIONARR_WEBAUTHN_ORIGIN must be an exact HTTPS origin.');
  }
  if (
    originValue !== origin.origin ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(
      'PROVISIONARR_WEBAUTHN_ORIGIN must contain only the scheme, hostname, and optional port.',
    );
  }
  const allowTestHttp = environment.PROVISIONARR_WEBAUTHN_TEST_ALLOW_HTTP === 'true';
  if (
    origin.protocol !== 'https:' &&
    !(allowTestHttp && origin.protocol === 'http:' && isLoopback(origin.hostname) && isLoopback(listenHost))
  ) {
    throw new Error('Passkeys require HTTPS. Plain HTTP is allowed only for explicit loopback tests.');
  }
  if (
    !/^[a-z0-9.-]+$/.test(rpIdValue) ||
    rpIdValue.startsWith('.') ||
    rpIdValue.endsWith('.') ||
    rpIdValue.includes('..') ||
    rpIdValue.includes(':')
  ) {
    throw new Error('PROVISIONARR_WEBAUTHN_RP_ID must be a hostname without a scheme, port, or path.');
  }
  const originHost = origin.hostname.toLowerCase();
  const rpMatches =
    originHost === rpIdValue ||
    (!net.isIP(originHost) && !net.isIP(rpIdValue) && originHost.endsWith(`.${rpIdValue}`));
  if (!rpMatches)
    throw new Error(
      'PROVISIONARR_WEBAUTHN_RP_ID must equal the origin hostname or its registrable parent domain.',
    );
  return {
    enabled: true,
    origin: origin.origin,
    rpId: rpIdValue,
    rpName:
      String(environment.PROVISIONARR_WEBAUTHN_RP_NAME || 'Provisionarr')
        .trim()
        .slice(0, 64) || 'Provisionarr',
    challengeTtlMs: DEFAULT_CHALLENGE_TTL_MS,
  };
}

function emptyState() {
  return { version: 1, userHandles: {}, credentials: [] };
}
function isBase64url(value, max = 4096) {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value)
  );
}
function normalizeName(value, fallback = 'Passkey') {
  const name = String(value || '')
    .trim()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 40);
  return name || fallback;
}
function normalizeTransports(value) {
  return [
    ...new Set(
      (Array.isArray(value) ? value : []).map(String).filter((item) => ALLOWED_TRANSPORTS.has(item)),
    ),
  ];
}
function validState(value) {
  if (
    !value ||
    value.version !== 1 ||
    !value.userHandles ||
    typeof value.userHandles !== 'object' ||
    Array.isArray(value.userHandles) ||
    !Array.isArray(value.credentials)
  )
    return false;
  if (!Object.values(value.userHandles).every((handle) => isBase64url(handle, 128))) return false;
  const ids = new Set(),
    records = new Set();
  return value.credentials.every((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      !item.recordId ||
      !item.userId ||
      !isBase64url(item.id) ||
      !isBase64url(item.publicKey, 16384)
    )
      return false;
    if (
      ids.has(item.id) ||
      records.has(item.recordId) ||
      !Number.isSafeInteger(item.counter) ||
      item.counter < 0
    )
      return false;
    if (!['singleDevice', 'multiDevice'].includes(item.deviceType) || typeof item.backedUp !== 'boolean')
      return false;
    ids.add(item.id);
    records.add(item.recordId);
    return true;
  });
}
function readStateSnapshot(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const value = JSON.parse(text);
    if (!validState(value)) throw new Error('unsupported or invalid data');
    return { state: value, text };
  } catch (cause) {
    if (cause?.code === 'ENOENT' && !fs.lstatSync(file, { throwIfNoEntry: false }))
      return { state: emptyState(), text: null };
    throw new Error(`Passkey storage is unavailable: ${cause.message}`);
  }
}
function loadState(file) {
  return readStateSnapshot(file).state;
}
function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
}
function safeEqualBase64url(left, right) {
  if (!isBase64url(left, 128) || !isBase64url(right, 128)) return false;
  try {
    const a = Buffer.from(String(left || ''), 'base64url'),
      b = Buffer.from(String(right || ''), 'base64url');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
function challengeKey(token) {
  return crypto
    .createHash('sha256')
    .update(String(token || ''))
    .digest('hex');
}
function trimMap(map) {
  while (map.size >= MAX_CHALLENGES) map.delete(map.keys().next().value);
}

class PasskeyService {
  constructor({
    config,
    file,
    clock = () => Date.now(),
    webauthn = {
      generateAuthenticationOptions,
      generateRegistrationOptions,
      verifyAuthenticationResponse,
      verifyRegistrationResponse,
    },
  }) {
    this.config = config;
    this.file = file;
    this.clock = clock;
    this.webauthn = webauthn;
    const snapshot = config.enabled ? readStateSnapshot(file) : { state: emptyState(), text: null };
    this.state = snapshot.state;
    this.persistedState = structuredClone(snapshot.state);
    this.persistedText = snapshot.text;
    this.registrationChallenges = new Map();
    this.authenticationChallenges = new Map();
    this.credentialLocks = new Map();
  }

  requireEnabled() {
    if (!this.config.enabled) throw error('PASSKEYS_DISABLED', 'Passkeys are not enabled.', 404);
  }
  save() {
    try {
      const current = readStateSnapshot(this.file);
      if (current.text !== this.persistedText)
        throw error(
          'PASSKEY_STORAGE_CHANGED',
          'Passkey storage changed. Check the data before retrying.',
          503,
        );
      atomicWriteJson(this.file, this.state);
      this.persistedState = structuredClone(this.state);
      this.persistedText = JSON.stringify(this.state, null, 2);
    } catch (cause) {
      this.state = structuredClone(this.persistedState);
      if (cause.code === 'PASSKEY_STORAGE_CHANGED') throw cause;
      throw error(
        'PASSKEY_STORAGE_UNAVAILABLE',
        'Passkey storage is unavailable. Check the data before retrying.',
        503,
      );
    }
  }
  userHandle(userId) {
    let handle = this.state.userHandles[userId];
    if (!handle) {
      handle = crypto.randomBytes(32).toString('base64url');
      this.state.userHandles[userId] = handle;
      this.save();
    }
    return handle;
  }
  publicCredential(item) {
    return {
      recordId: item.recordId,
      name: item.name,
      createdAt: item.createdAt,
      lastUsedAt: item.lastUsedAt || null,
      deviceType: item.deviceType,
      backedUp: item.backedUp,
    };
  }
  list(userId) {
    this.requireEnabled();
    return this.state.credentials
      .filter((item) => item.userId === userId)
      .map((item) => this.publicCredential(item));
  }

  storeChallenge(map, record, key = crypto.randomBytes(32).toString('base64url')) {
    trimMap(map);
    map.set(key, { ...record, expires: this.clock() + this.config.challengeTtlMs });
    return key;
  }
  consumeChallenge(map, key, code) {
    const record = map.get(key);
    map.delete(key);
    if (!record || record.expires < this.clock())
      throw error(code, 'The passkey request expired. Start again.', 409);
    return record;
  }

  async registrationOptions({ user, sessionKey }) {
    this.requireEnabled();
    const userHandle = this.userHandle(user.id);
    const options = await this.webauthn.generateRegistrationOptions({
      rpName: this.config.rpName,
      rpID: this.config.rpId,
      userID: Buffer.from(userHandle, 'base64url'),
      userName: user.username,
      userDisplayName: user.displayName || user.username,
      timeout: this.config.challengeTtlMs,
      attestationType: 'none',
      excludeCredentials: this.state.credentials
        .filter((item) => item.userId === user.id)
        .map((item) => ({ id: item.id, transports: item.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const challengeId = this.storeChallenge(this.registrationChallenges, {
      purpose: 'register',
      challenge: options.challenge,
      userId: user.id,
      userHandle,
      sessionKey,
    });
    return { challengeId, options };
  }

  async verifyRegistration({ challengeId, user, sessionKey, response, name }) {
    this.requireEnabled();
    const challenge = this.consumeChallenge(
      this.registrationChallenges,
      String(challengeId || ''),
      'PASSKEY_REGISTRATION_EXPIRED',
    );
    if (
      challenge.purpose !== 'register' ||
      challenge.userId !== user.id ||
      challenge.sessionKey !== sessionKey ||
      !safeEqualBase64url(challenge.userHandle, this.state.userHandles[user.id])
    ) {
      throw error(
        'PASSKEY_REGISTRATION_BINDING',
        'The passkey request no longer matches this account. Start again.',
        409,
      );
    }
    let verification;
    try {
      verification = await this.webauthn.verifyRegistrationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: this.config.origin,
        expectedRPID: this.config.rpId,
        requireUserVerification: true,
      });
    } catch {
      throw error('PASSKEY_REGISTRATION_FAILED', 'Provisionarr could not verify that passkey. Try again.');
    }
    if (!verification.verified || !verification.registrationInfo?.userVerified)
      throw error('PASSKEY_REGISTRATION_FAILED', 'Provisionarr could not verify that passkey. Try again.');
    const info = verification.registrationInfo,
      credential = info.credential;
    if (this.state.credentials.some((item) => item.id === credential.id))
      throw error('PASSKEY_ALREADY_REGISTERED', 'That passkey is already registered.', 409);
    const now = new Date(this.clock()).toISOString();
    const saved = {
      recordId: crypto.randomUUID(),
      userId: user.id,
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: normalizeTransports(credential.transports || response?.response?.transports),
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      name: normalizeName(name),
      createdAt: now,
      lastUsedAt: null,
    };
    this.state.credentials.push(saved);
    this.save();
    return this.publicCredential(saved);
  }

  async authenticationOptions() {
    this.requireEnabled();
    const options = await this.webauthn.generateAuthenticationOptions({
      rpID: this.config.rpId,
      timeout: this.config.challengeTtlMs,
      userVerification: 'required',
      allowCredentials: [],
    });
    const flowToken = crypto.randomBytes(32).toString('base64url');
    this.storeChallenge(
      this.authenticationChallenges,
      { purpose: 'authenticate', challenge: options.challenge },
      challengeKey(flowToken),
    );
    return { flowToken, options };
  }

  async withCredentialLock(id, operation) {
    const previous = this.credentialLocks.get(id) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const current = previous.then(() => gate);
    this.credentialLocks.set(id, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.credentialLocks.get(id) === current) this.credentialLocks.delete(id);
    }
  }

  async verifyAuthentication({ flowToken, response, userExists }) {
    this.requireEnabled();
    const challenge = this.consumeChallenge(
      this.authenticationChallenges,
      challengeKey(flowToken),
      'PASSKEY_AUTHENTICATION_EXPIRED',
    );
    if (challenge.purpose !== 'authenticate')
      throw error(
        'PASSKEY_AUTHENTICATION_FAILED',
        'Passkey sign-in failed. Try again or use your password.',
        401,
      );
    const credentialId = String(response?.id || '');
    return this.withCredentialLock(credentialId, async () => {
      const stored = this.state.credentials.find((item) => item.id === credentialId);
      if (!stored || !userExists(stored.userId))
        throw error(
          'PASSKEY_AUTHENTICATION_FAILED',
          'Passkey sign-in failed. Try again or use your password.',
          401,
        );
      let verification;
      try {
        const verificationCounter =
          stored.deviceType === 'multiDevice' || stored.backedUp ? 0 : stored.counter;
        verification = await this.webauthn.verifyAuthenticationResponse({
          response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: this.config.origin,
          expectedRPID: this.config.rpId,
          credential: {
            id: stored.id,
            publicKey: Buffer.from(stored.publicKey, 'base64url'),
            counter: verificationCounter,
            transports: stored.transports,
          },
          requireUserVerification: true,
        });
      } catch {
        throw error(
          'PASSKEY_AUTHENTICATION_FAILED',
          'Passkey sign-in failed. Try again or use your password.',
          401,
        );
      }
      const expectedHandle = this.state.userHandles[stored.userId];
      if (
        !verification.verified ||
        !verification.authenticationInfo?.userVerified ||
        !safeEqualBase64url(response?.response?.userHandle, expectedHandle)
      ) {
        throw error(
          'PASSKEY_AUTHENTICATION_FAILED',
          'Passkey sign-in failed. Try again or use your password.',
          401,
        );
      }
      stored.deviceType = verification.authenticationInfo.credentialDeviceType;
      stored.backedUp = verification.authenticationInfo.credentialBackedUp;
      stored.counter =
        stored.deviceType === 'multiDevice' || stored.backedUp
          ? 0
          : verification.authenticationInfo.newCounter;
      stored.lastUsedAt = new Date(this.clock()).toISOString();
      this.save();
      return { userId: stored.userId, credential: this.publicCredential(stored) };
    });
  }

  rename(userId, recordId, name) {
    this.requireEnabled();
    const item = this.state.credentials.find(
      (credential) => credential.recordId === recordId && credential.userId === userId,
    );
    if (!item) throw error('PASSKEY_NOT_FOUND', 'Passkey not found.', 404);
    item.name = normalizeName(name);
    this.save();
    return this.publicCredential(item);
  }
  remove(userId, recordId) {
    this.requireEnabled();
    const index = this.state.credentials.findIndex(
      (credential) => credential.recordId === recordId && credential.userId === userId,
    );
    if (index < 0) throw error('PASSKEY_NOT_FOUND', 'Passkey not found.', 404);
    this.state.credentials.splice(index, 1);
    this.save();
  }
  removeUser(userId) {
    if (!this.config.enabled) return;
    const before = this.state.credentials.length;
    const hadHandle = Object.prototype.hasOwnProperty.call(this.state.userHandles, userId);
    this.state.credentials = this.state.credentials.filter((item) => item.userId !== userId);
    delete this.state.userHandles[userId];
    if (this.state.credentials.length !== before || hadHandle) this.save();
  }
  cleanup() {
    const now = this.clock();
    for (const map of [this.registrationChallenges, this.authenticationChallenges])
      for (const [key, value] of map) if (value.expires < now) map.delete(key);
  }
}

module.exports = { PasskeyService, resolveWebAuthnConfig, normalizeName, loadState, emptyState };
