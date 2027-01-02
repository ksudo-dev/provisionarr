const http = require('node:http');
const https = require('node:https');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');
const net = require('net');
const arrOrchestrator = require('./lib/arr-orchestrator');
const arrBootstrapOrchestrator = require('./lib/arr-bootstrap-orchestrator');
const prowlarrOrchestrator = require('./lib/prowlarr-orchestrator');
const { prowlarrCompatibility, qBittorrentCompatibility } = require('./lib/arr-compatibility');
const {
  normalizeOrchestrationUrl,
  normalizeOrchestrationKey,
  normalizeQbittorrentUsername,
  normalizeQbittorrentPassword,
} = require('./lib/arr-connections');
const { stackBundle } = require('./lib/stack-bundle');
const { createAdminAlerts } = require('./lib/admin-alerts');
const { createTmdbDiscovery } = require('./lib/tmdb-discovery');
const tmdbDiscovery = createTmdbDiscovery({ tokenFile: process.env.PROVISIONARR_TMDB_TOKEN_FILE });
const { createTraktDiscovery } = require('./lib/trakt-discovery');
const traktDiscovery = createTraktDiscovery({ clientIdFile: process.env.PROVISIONARR_TRAKT_CLIENT_ID_FILE });

const { mediaIdentities, createOwnedMatcher } = require('./lib/owned-media');
const { createMovieCollections } = require('./lib/movie-collections');
const {
  WINDOWS: QUOTA_WINDOWS,
  quotaLimit,
  policyFor: quotaPolicyFor,
  createQuotaStore,
} = require('./lib/request-quotas');
const { PasskeyService, resolveWebAuthnConfig } = require('./lib/passkeys');

const ROOT = __dirname;
const PUBLIC_ROOT = path.join(ROOT, 'public');
const PASSKEY_BROWSER_BUNDLE = path.join(
  ROOT,
  'node_modules',
  '@simplewebauthn',
  'browser',
  'dist',
  'bundle',
  'index.umd.min.js',
);
const PORT = Number(process.env.PORT || 3000);
const env = (name, legacy, fallback = '') => process.env[name] ?? process.env[legacy] ?? fallback;
function isLoopbackHost(host = '') {
  const value = String(host)
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return value === 'localhost' || value === '::1' || (net.isIP(value) === 4 && value.split('.')[0] === '127');
}
function isTrustedPrivateHost(host = '') {
  const value = String(host)
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (isLoopbackHost(value)) return true;
  const family = net.isIP(value);
  if (family === 4) {
    const parts = value.split('.').map(Number),
      [first, second] = parts;
    return (
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 100 && second >= 64 && second <= 127)
    );
  }
  if (family === 6) return value.startsWith('fc') || value.startsWith('fd');
  return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(value) || value.endsWith('.local') || value.endsWith('.home.arpa');
}
const LISTEN_HOST = env('PROVISIONARR_LISTEN_HOST', 'ARR_HOME_LISTEN_HOST', '127.0.0.1');
const HOST = env('PROVISIONARR_HOST', 'ARR_HOME_HOST', '127.0.0.1');
const CONFIG_ROOT = env('PROVISIONARR_CONFIG_ROOT', 'ARR_HOME_CONFIG_ROOT', '/data');
const MEDIA_ROOT = env('PROVISIONARR_MEDIA_ROOT', 'ARR_HOME_MEDIA_ROOT', '/media');
const MIN_FREE_GB = Number(env('PROVISIONARR_MIN_FREE_GB', 'ARR_HOME_MIN_FREE_GB', '50'));
const MIN_FREE_PERCENT = Number(env('PROVISIONARR_MIN_FREE_PERCENT', 'ARR_HOME_MIN_FREE_PERCENT', '15'));
const ACCESS_CODE = env('PROVISIONARR_ACCESS_CODE', 'ARR_HOME_ACCESS_CODE');
const requestLog = env(
  'PROVISIONARR_REQUEST_LOG',
  'ARR_HOME_REQUEST_LOG',
  path.join(CONFIG_ROOT, 'arr-home', 'requests.json'),
);
const QBIT_URL = env('PROVISIONARR_QBIT_URL', 'ARR_HOME_QBIT_URL', 'http://127.0.0.1:8080');
const QBIT_USERNAME = env('PROVISIONARR_QBIT_USERNAME', 'ARR_HOME_QBIT_USERNAME');
const QBIT_PASSWORD = env('PROVISIONARR_QBIT_PASSWORD', 'ARR_HOME_QBIT_PASSWORD');
const EMBY_URL = env('PROVISIONARR_EMBY_URL', 'ARR_HOME_EMBY_URL');
const EMBY_API_KEY = env('PROVISIONARR_EMBY_API_KEY', 'ARR_HOME_EMBY_API_KEY');
const TRUST_PROXY = env('PROVISIONARR_TRUST_PROXY', 'ARR_HOME_TRUST_PROXY') === 'true';
const secureCookieSetting = env('PROVISIONARR_SECURE_COOKIES', 'ARR_HOME_SECURE_COOKIES');
const SECURE_COOKIES = secureCookieSetting ? secureCookieSetting === 'true' : !isLoopbackHost(LISTEN_HOST);
const ALLOW_INSECURE_UPSTREAMS =
  env('PROVISIONARR_ALLOW_INSECURE_UPSTREAMS', 'ARR_HOME_ALLOW_INSECURE_UPSTREAMS') === 'true';
const REQUEST_TIMEOUT_MS = Math.max(
  5000,
  Math.min(
    120000,
    Number(env('PROVISIONARR_REQUEST_TIMEOUT_MS', 'ARR_HOME_REQUEST_TIMEOUT_MS', '15000')) || 15000,
  ),
);
const configuredUpstreamLimit = Number(
  env('PROVISIONARR_MAX_UPSTREAM_BYTES', 'ARR_HOME_MAX_UPSTREAM_BYTES', String(10 * 1024 * 1024)),
);
const MAX_UPSTREAM_BYTES = Number.isFinite(configuredUpstreamLimit)
  ? Math.max(1048576, configuredUpstreamLimit)
  : 10 * 1024 * 1024;
const DATA_ROOT = path.dirname(requestLog);
const adminAlerts = createAdminAlerts({
  endpointFile: process.env.PROVISIONARR_ADMIN_WEBHOOK_FILE,
  stateFile: path.join(DATA_ROOT, 'admin-alert-state.json'),
});
const ADMIN_FILE = env('PROVISIONARR_ADMIN_FILE', 'ARR_HOME_ADMIN_FILE', path.join(DATA_ROOT, 'admin.json'));
const USERS_FILE = env('PROVISIONARR_USERS_FILE', 'ARR_HOME_USERS_FILE', path.join(DATA_ROOT, 'users.json'));
const SETTINGS_FILE = env(
  'PROVISIONARR_SETTINGS_FILE',
  'ARR_HOME_SETTINGS_FILE',
  path.join(DATA_ROOT, 'settings.json'),
);
const SETUP_TOKEN_FILE = env(
  'PROVISIONARR_SETUP_TOKEN_FILE',
  'ARR_HOME_SETUP_TOKEN_FILE',
  path.join(DATA_ROOT, 'setup-token.txt'),
);
const AUDIT_FILE = env('PROVISIONARR_AUDIT_FILE', 'ARR_HOME_AUDIT_FILE', path.join(DATA_ROOT, 'audit.jsonl'));
const NOTIFICATION_STATE_FILE = env(
  'PROVISIONARR_NOTIFICATION_STATE_FILE',
  'ARR_HOME_NOTIFICATION_STATE_FILE',
  path.join(DATA_ROOT, 'notification-state.json'),
);
const SESSION_FILE = env(
  'PROVISIONARR_SESSION_FILE',
  'ARR_HOME_SESSION_FILE',
  path.join(DATA_ROOT, 'sessions.json'),
);
const QUOTA_FILE = env(
  'PROVISIONARR_QUOTA_FILE',
  'ARR_HOME_QUOTA_FILE',
  path.join(DATA_ROOT, 'request-quotas.json'),
);
const PASSKEYS_FILE = env(
  'PROVISIONARR_PASSKEYS_FILE',
  'ARR_HOME_PASSKEYS_FILE',
  path.join(DATA_ROOT, 'passkeys.json'),
);
const ORCHESTRATION_WRITES_ENABLED =
  env('PROVISIONARR_ORCHESTRATION_WRITES_ENABLED', 'ARR_HOME_ORCHESTRATION_WRITES_ENABLED', 'false') ===
  'true';
const FIXTURE_ADMIN_CONTROLS =
  env('PROVISIONARR_FIXTURE_ADMIN_CONTROLS', 'ARR_HOME_FIXTURE_ADMIN_CONTROLS', 'false') === 'true';
// This transport is deliberately separate from configured ARR connections. It
// exists only for isolated fixture tests and is disabled unless both flags are set.
const TEST_FIXTURE_MONITOR_TRANSPORT =
  env('PROVISIONARR_TEST_FIXTURE_MONITOR_TRANSPORT', 'ARR_HOME_TEST_FIXTURE_MONITOR_TRANSPORT', 'false') ===
  'true';
const TEST_FIXTURE_MONITOR_SEED = env(
  'PROVISIONARR_TEST_FIXTURE_MONITOR_SEED',
  'ARR_HOME_TEST_FIXTURE_MONITOR_SEED',
  '',
);
const TEST_FIXTURE_MONITOR_MODE = env(
  'PROVISIONARR_TEST_FIXTURE_MONITOR_MODE',
  'ARR_HOME_TEST_FIXTURE_MONITOR_MODE',
  'success',
);
const TVMAZE_ENABLED = env('PROVISIONARR_TVMAZE_ENABLED', 'ARR_HOME_TVMAZE_ENABLED', 'false') === 'true';
const TVMAZE_PAGE = Math.max(
  0,
  Math.min(1000, Number.parseInt(env('PROVISIONARR_TVMAZE_PAGE', 'ARR_HOME_TVMAZE_PAGE', '0'), 10) || 0),
);
const TVMAZE_FIXTURE_MODE =
  env('PROVISIONARR_TVMAZE_FIXTURE_MODE', 'ARR_HOME_TVMAZE_FIXTURE_MODE', 'false') === 'true';
const TVMAZE_FIXED_URL = 'https://api.tvmaze.com/shows';
let tvmazeBackoffUntil = 0;
const ORCHESTRATION_BACKUP_ROOT = env(
  'PROVISIONARR_ORCHESTRATION_BACKUP_ROOT',
  'ARR_HOME_ORCHESTRATION_BACKUP_ROOT',
  path.join(DATA_ROOT, 'orchestration-backups'),
);
const ORCHESTRATION_CONNECTIONS_FILE = env(
  'PROVISIONARR_ORCHESTRATION_CONNECTIONS_FILE',
  'ARR_HOME_ORCHESTRATION_CONNECTIONS_FILE',
  path.join(DATA_ROOT, 'orchestration-connections.json'),
);
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const APP_STARTED_AT = new Date().toISOString();
const webauthnConfig = resolveWebAuthnConfig(process.env, LISTEN_HOST);
const passkeyHost = webauthnConfig.enabled ? new URL(webauthnConfig.origin).host : null;
const httpsPasskeys = webauthnConfig.enabled && webauthnConfig.origin.startsWith('https://');
const passkeys = new PasskeyService({ config: webauthnConfig, file: PASSKEYS_FILE });
let qbitCookie = '';
let qbitLoginPromise = null;

const pendingActions = new Map();
const mediaRefs = new Map();
const rateLimits = new Map();
const {
  responseCache,
  cachedAsync,
  sweep: sweepCache,
} = require('./lib/response-cache').createResponseCache();
const withRequestAdmission = require('./lib/work-queue').createAdmissionQueue();
const orchestrationPlans = new Map();
const bootstrapPlans = new Map();
const prowlarrPlans = new Map();
const adminCatalogPlans = new Map();
const quotaStore = createQuotaStore({ file: QUOTA_FILE });
const { recoverAdmissions, legacyHistoryMatch } = require('./lib/request-recovery');
function loadFixtureMonitorStore() {
  if (!TEST_FIXTURE_MONITOR_TRANSPORT) return new Map();
  let parsed;
  try {
    parsed = JSON.parse(TEST_FIXTURE_MONITOR_SEED || '{}');
  } catch {
    return new Map();
  }
  const store = new Map();
  for (const type of ['movie', 'series'])
    for (const item of Array.isArray(parsed?.[type]) ? parsed[type] : []) {
      const id = String(item?.id || '');
      if (/^[1-9]\d*$/.test(id)) store.set(`${type}:${id}`, JSON.parse(JSON.stringify(item)));
    }
  return store;
}
const fixtureMonitorStore = loadFixtureMonitorStore();
const fixtureMonitorReads = new Map();
let orchestrationApplyLocked = false;
const MAP_LIMITS = {
  sessions: 5000,
  pendingActions: 2000,
  mediaRefs: 10000,
  rateLimits: 10000,
  orchestrationPlans: 200,
  bootstrapPlans: 100,
  prowlarrPlans: 100,
  adminCatalogPlans: 200,
};

const defaultSettings = {
  appName: 'Provisionarr',
  minFreeGb: MIN_FREE_GB,
  minFreePercent: MIN_FREE_PERCENT,
  setupMode: '',
  movieQualityProfileId: null,
  tvQualityProfileId: null,
  autoSearch: true,
  allowUserRefetch: false,
  userAutoApprove: true,
  userActiveRequestLimit: 3,
  pauseRequestsWhenStorageLow: true,
  userRequestLimitHourly: null,
  userRequestLimit12Hours: null,
  userRequestLimit24Hours: null,
  discoveryLimit: 12,
  notificationsEnabled: true,
  notifyAvailable: true,
  notifyFailed: true,
  notifyDiskLow: true,
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPass: '',
  smtpFrom: '',
};

const { atomicWriteJson, createStores, retainHistory } = require('./lib/persistence');
const stores = createStores({ settings: SETTINGS_FILE, users: USERS_FILE, requests: requestLog });
const savedSettings = stores.settings.read();
const initialOwner = loadUsers().some((user) => user.role === 'owner');
loadRequests();
let runtimeSettings = { ...defaultSettings, ...savedSettings };
if (['ARR Home', 'ARRstack'].includes(runtimeSettings.appName)) runtimeSettings.appName = 'Provisionarr';
function saveSettings(next) {
  const settings = { ...defaultSettings, ...next };
  stores.settings.read();
  stores.settings.write(settings);
  runtimeSettings = settings;
  return settings;
}
if (!savedSettings) saveSettings(runtimeSettings);
function publicSettings() {
  const { smtpPass, ...safe } = runtimeSettings;
  return { ...safe, smtpPasswordSet: Boolean(smtpPass) };
}
function setupToken() {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  try {
    return fs.readFileSync(SETUP_TOKEN_FILE, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const token = crypto.randomBytes(18).toString('base64url');
    fs.writeFileSync(SETUP_TOKEN_FILE, token + '\n', { mode: 0o600, flag: 'wx' });
    console.log(`Provisionarr owner setup token created at ${SETUP_TOKEN_FILE}`);
    return token;
  }
}
const OWNER_SETUP_TOKEN = initialOwner ? '' : setupToken();

const services = {
  sonarr: {
    id: 'sonarr',
    label: 'TV',
    port: 8989,
    type: 'series',
    search: '/api/v3/series/lookup',
    library: '/api/v3/series',
  },
  radarr: {
    id: 'radarr',
    label: 'Movies',
    port: 7878,
    type: 'movie',
    search: '/api/v3/movie/lookup',
    library: '/api/v3/movie',
  },
  prowlarr: {
    id: 'prowlarr',
    label: 'Prowlarr',
    port: 9696,
    type: 'indexer',
    system: '/api/v1/system/status',
    health: '/api/v1/health',
    indexers: '/api/v1/indexer',
  },
};

const ORCHESTRATION_SERVICE_IDS = Object.freeze(['sonarr', 'radarr']);
const API_KEY_CONNECTION_IDS = Object.freeze(['sonarr', 'radarr', 'prowlarr']);
const movieCollections = createMovieCollections({
  radarr: (endpoint) => api(services.radarr, endpoint),
  tmdb: tmdbDiscovery.configured()
    ? (endpoint, options) => tmdbDiscovery.collectionData(endpoint, options)
    : undefined,
});

function loadOrchestrationConnections() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ORCHESTRATION_CONNECTIONS_FILE, 'utf8'));
    if (parsed?.version !== 1 || !parsed.services || typeof parsed.services !== 'object')
      return { version: 1, services: {} };
    const saved = {};
    for (const id of API_KEY_CONNECTION_IDS) {
      const item = parsed.services[id];
      if (!item) continue;
      try {
        saved[id] = {
          url: normalizeOrchestrationUrl(item.url),
          apiKey: normalizeOrchestrationKey(item.apiKey),
        };
      } catch {}
    }
    const qbit = parsed.services.qbittorrent;
    if (qbit)
      try {
        saved.qbittorrent = {
          url: normalizeOrchestrationUrl(qbit.url),
          username: normalizeQbittorrentUsername(qbit.username),
          password: normalizeQbittorrentPassword(qbit.password),
        };
      } catch {}
    return { version: 1, services: saved };
  } catch {
    return { version: 1, services: {} };
  }
}

let orchestrationConnectionState = loadOrchestrationConnections();

function keyFor(id) {
  try {
    const xml = fs.readFileSync(path.join(CONFIG_ROOT, id, 'config.xml'), 'utf8');
    return (xml.match(/<ApiKey>([^<]+)<\/ApiKey>/i) || [])[1] || '';
  } catch {
    return process.env[`${id.toUpperCase()}_API_KEY`] || '';
  }
}
for (const service of Object.values(services)) {
  service.url = normalizeOrchestrationUrl(
    process.env[`${service.id.toUpperCase()}_URL`] || `http://${HOST}:${service.port}`,
  );
  service.key = keyFor(service.id);
  const saved = orchestrationConnectionState.services[service.id];
  if (saved) {
    service.url = saved.url;
    service.key = saved.apiKey;
  }
}
let qbitConnection = {
  url: QBIT_URL.trim() ? normalizeOrchestrationUrl(QBIT_URL) : '',
  username: QBIT_USERNAME,
  password: QBIT_PASSWORD,
};
if (orchestrationConnectionState.services.qbittorrent)
  qbitConnection = { ...orchestrationConnectionState.services.qbittorrent };

function publicOrchestrationConnection(service) {
  const saved = Boolean(orchestrationConnectionState.services[service.id]);
  return {
    id: service.id,
    label: orchestrationLabel(service),
    url: normalizeOrchestrationUrl(service.url),
    apiKeySet: Boolean(service.key),
    source: saved ? 'saved' : service.key ? 'server' : 'missing',
  };
}

function publicQbittorrentConnection() {
  const saved = Boolean(orchestrationConnectionState.services.qbittorrent);
  return {
    id: 'qbittorrent',
    label: 'qBittorrent',
    url: qbitConnection.url,
    usernameSet: Boolean(qbitConnection.username),
    passwordSet: Boolean(qbitConnection.password),
    source: saved ? 'saved' : qbitConnection.username || qbitConnection.password ? 'server' : 'missing',
  };
}

function publicOrchestrationConnections() {
  return [
    ...API_KEY_CONNECTION_IDS.map((id) => publicOrchestrationConnection(services[id])),
    publicQbittorrentConnection(),
  ];
}

function saveOrchestrationConnection(service, candidate) {
  orchestrationConnectionState = {
    version: 1,
    services: {
      ...orchestrationConnectionState.services,
      [service.id]: { url: candidate.url, apiKey: candidate.key },
    },
  };
  atomicWriteJson(ORCHESTRATION_CONNECTIONS_FILE, orchestrationConnectionState);
  service.url = candidate.url;
  service.key = candidate.key;
  responseCache.clear();
  orchestrationPlans.clear();
  bootstrapPlans.clear();
  prowlarrPlans.clear();
}

function saveQbittorrentConnection(candidate) {
  orchestrationConnectionState = {
    version: 1,
    services: {
      ...orchestrationConnectionState.services,
      qbittorrent: { url: candidate.url, username: candidate.username, password: candidate.password },
    },
  };
  atomicWriteJson(ORCHESTRATION_CONNECTIONS_FILE, orchestrationConnectionState);
  qbitConnection = { ...candidate };
  qbitCookie = '';
  responseCache.clear();
  bootstrapPlans.clear();
}

const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy':
    'camera=(), microphone=(), geolocation=(), publickey-credentials-create=(self), publickey-credentials-get=(self)',
  'cross-origin-opener-policy': 'same-origin',
  ...(SECURE_COOKIES ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
};
const USER_ATTENTION_MESSAGE = 'Something needs attention. Please contact your system administrator.';
function json(res, status, body, extra = {}) {
  res.writeHead(status, {
    ...securityHeaders,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(JSON.stringify(body));
}

function loadUsers() {
  return stores.users.read();
}
function saveUsers(users) {
  stores.users.write(users);
}
const APPEARANCE_OPTIONS = Object.freeze({
  theme: new Set([
    'graphite',
    'slate',
    'indigo',
    'emerald',
    'cobalt',
    'aubergine',
    'copper',
    'rosewood',
    'arctic',
    'solarized',
  ]),
  density: new Set(['comfortable', 'compact']),
  sidebar: new Set(['expanded', 'compact']),
  poster: new Set(['small', 'balanced', 'large']),
});
function validateAppearance(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4 ||
    Object.keys(APPEARANCE_OPTIONS).some(
      (key) => !Object.prototype.hasOwnProperty.call(value, key) || !APPEARANCE_OPTIONS[key].has(value[key]),
    )
  )
    throw Object.assign(new Error('Choose a supported theme, density, sidebar, and poster size.'), {
      statusCode: 400,
      code: 'APPEARANCE_INVALID',
    });
  return { theme: value.theme, density: value.density, sidebar: value.sidebar, poster: value.poster };
}
function safeUser(user) {
  return user
    ? {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        email: user.email || '',
        avatar: user.avatar || '',
        role: user.role,
        preferences: user.preferences || {},
      }
    : null;
}
function sanitizeAvatar(value, current = '') {
  if (value === undefined) return current;
  if (value === '') return '';
  const match = String(value).match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error('Profile picture must be a JPEG, PNG, or WebP image.');
  const data = Buffer.from(match[2], 'base64');
  if (!data.length || data.length > 256 * 1024) throw new Error('Profile picture is too large.');
  const png = data.length >= 8 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const jpeg = data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const webp =
    data.length >= 12 &&
    data.subarray(0, 4).toString() === 'RIFF' &&
    data.subarray(8, 12).toString() === 'WEBP';
  if (!png && !jpeg && !webp) throw new Error('Profile picture content is not a valid supported image.');
  return `data:image/${match[1]};base64,${match[2]}`;
}
function trimMap(map, limit) {
  while (map.size >= limit) map.delete(map.keys().next().value);
}
function setBounded(map, key, value, limit) {
  if (!map.has(key)) trimMap(map, limit);
  map.set(key, value);
}
const {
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
} = require('./lib/sessions').createSessions({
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
});
function clientIp(req) {
  const source = TRUST_PROXY ? req.headers['x-forwarded-for'] : req.socket.remoteAddress;
  return String(source || 'unknown')
    .split(',')[0]
    .trim();
}
function rateSubject(req) {
  const key = sessionKey(cookieMap(req).arr_session);
  return key && sessions.has(key) ? `session:${key}` : `ip:${clientIp(req)}`;
}
function limitedKey(key, limit, windowMs = 60000) {
  const now = Date.now(),
    hits = (rateLimits.get(key) || []).filter((x) => x > now - windowMs);
  hits.push(now);
  setBounded(rateLimits, key, hits, MAP_LIMITS.rateLimits);
  return hits.length > limit;
}
function limited(req, bucket, limit, windowMs = 60000) {
  return limitedKey(`${rateSubject(req)}:${bucket}`, limit, windowMs);
}
function cleanupTransientState() {
  sweepCache();
  const now = Date.now();
  let sessionsChanged = false;
  for (const [key, value] of sessions)
    if (value.expires < now) {
      sessions.delete(key);
      sessionsChanged = true;
    }
  if (sessionsChanged) saveSessions();
  for (const [key, value] of pendingActions)
    if (value.expires < now || value.used) pendingActions.delete(key);
  for (const [key, value] of mediaRefs) if (value.expires < now) mediaRefs.delete(key);
  for (const [key, value] of orchestrationPlans)
    if (value.expires < now || value.used) orchestrationPlans.delete(key);
  for (const [key, value] of bootstrapPlans)
    if (value.expires < now || value.used) bootstrapPlans.delete(key);
  for (const [key, value] of prowlarrPlans) if (value.expires < now || value.used) prowlarrPlans.delete(key);
  for (const [key, hits] of rateLimits) {
    const fresh = hits.filter((x) => x > now - 15 * 60 * 1000);
    if (fresh.length) rateLimits.set(key, fresh);
    else rateLimits.delete(key);
  }
  passkeys.cleanup();
}

const { audit, auditEntries } = require('./lib/audit').createAudit({
  DATA_ROOT,
  AUDIT_FILE,
  sessionFor,
  clientIp,
  loadUsers,
});
const { collectUpstream, collectUpstreamBuffer, upstreamTransport, api, embyApi } =
  require('./lib/upstream').createUpstream({
    ALLOW_INSECURE_UPSTREAMS,
    MAX_UPSTREAM_BYTES,
    isTrustedPrivateHost,
    EMBY_URL,
    EMBY_API_KEY,
  });
async function embyUsers() {
  if (!EMBY_URL || !EMBY_API_KEY) return [];
  const response = await embyApi('/Users');
  if (response.status < 200 || response.status >= 300) return [];
  return (Array.isArray(response.data) ? response.data : [])
    .filter((user) => !user.Policy?.IsDisabled)
    .map((user) => ({ id: String(user.Id), name: String(user.Name || 'Emby user').slice(0, 80) }));
}
function mapEmbyItem(item) {
  const isSeries = item.Type === 'Series',
    providers = Object.fromEntries(
      Object.entries(item.ProviderIds || {}).map(([key, value]) => [key.toLowerCase(), value]),
    ),
    mapped = {
      id: item.Id,
      embyId: item.Id,
      kind: isSeries ? 'series' : 'movie',
      service: isSeries ? 'TV' : 'Movies',
      serviceId: isSeries ? 'sonarr' : 'radarr',
      title: item.Name || 'Untitled',
      year: item.ProductionYear || null,
      releaseDate: item.PremiereDate || null,
      rating: Number.isFinite(Number(item.CommunityRating)) ? Number(item.CommunityRating) : null,
      overview: item.Overview || '',
      poster: item.ImageTags?.Primary ? `/api/images/emby/${encodeURIComponent(item.Id)}` : null,
      tmdbId: providers.tmdb || null,
      tvdbId: providers.tvdb || null,
      imdbId: providers.imdb || null,
      dateCreated: item.DateCreated || null,
      seasons: [],
    };
  return { ...mapped, identity: mediaIdentity(mapped), detailPath: titleDetailPath(mapped) };
}
async function collectEmbyLibrary(userId = '') {
  if (!EMBY_URL && !EMBY_API_KEY) return { connected: false, items: [], message: 'Emby is not configured.' };
  if (!EMBY_URL || !EMBY_API_KEY) throw new Error('Emby library is unavailable.');
  const userPath = userId ? `/Users/${encodeURIComponent(userId)}/Items` : '/Items',
    limit = 250,
    rows = [],
    seen = new Set();
  let startIndex = 0;
  for (let page = 0; page < 400; page++) {
    const endpoint = `${userPath}?Recursive=true&IncludeItemTypes=Movie,Series&Fields=Overview,ProviderIds,DateCreated,ProductionYear,PremiereDate,CommunityRating&ImageTypeLimit=1&EnableImageTypes=Primary&SortBy=SortName&SortOrder=Ascending&StartIndex=${startIndex}&Limit=${limit}`;
    const response = await embyApi(endpoint);
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data?.Items))
      throw new Error('Emby library is unavailable.');
    const items = response.data.Items,
      total = response.data.TotalRecordCount;
    if (total !== undefined && (!Number.isInteger(total) || total < 0))
      throw new Error('Emby library inventory is incomplete.');
    let added = 0;
    for (const item of items) {
      if (!item.Id || seen.has(item.Id)) throw new Error('Emby library inventory is incomplete.');
      seen.add(item.Id);
      rows.push(item);
      added++;
    }
    startIndex += items.length;
    if (total !== undefined ? startIndex >= total : items.length < limit)
      return { connected: true, server: 'Emby', items: rows.map(mapEmbyItem), total: rows.length };
    if (!items.length || !added) throw new Error('Emby library inventory is incomplete.');
  }
  throw new Error('Emby library inventory exceeds the supported page limit.');
}
async function embyLibrary(userId = '', refresh = false) {
  const cacheKey = `emby-library:${userId || 'shared'}`;
  if (refresh) responseCache.delete(cacheKey);
  return cachedAsync(cacheKey, 30000, () => collectEmbyLibrary(userId));
}
async function libraryCatalog(options = {}) {
  const settings = catalogOptions(options),
    library = await embyLibrary();
  if (!library.connected)
    return {
      ...library,
      status: 'unavailable',
      type: settings.type,
      sort: settings.sort,
      page: settings.page,
      pageSize: settings.pageSize,
      total: 0,
      totalPages: 0,
      hasMore: false,
      items: [],
    };
  const typed = settings.type ? library.items.filter((item) => item.kind === settings.type) : library.items;
  const page = pageRows(sortLibrary(typed, settings.sort), settings);
  return {
    ...library,
    status: page.total ? 'ready' : 'empty',
    type: settings.type,
    sort: settings.sort,
    ...page,
  };
}
function recommendationSeeds(history, library) {
  const seen = new Set(),
    seeds = [];
  for (const [items, prefix] of [
    [history, 'Because you watched'],
    [library, 'Because you have'],
  ])
    for (const item of items) {
      const identity = item.identity || `${item.kind}:${item.id}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      seeds.push({ item, reason: `${prefix} ${item.title}` });
    }
  return seeds;
}
async function embyInspiredRecommendations(limit = 12, userId = '') {
  if (!userId || !EMBY_URL || !EMBY_API_KEY) return { items: [], owned: new Set() };
  const [library, historyResponse] = await Promise.all([
    embyLibrary(userId),
    embyApi(
      `/Users/${encodeURIComponent(userId)}/Items?Recursive=true&IncludeItemTypes=Movie,Series&Filters=IsPlayed&SortBy=DatePlayed&SortOrder=Descending&Limit=8&Fields=ProviderIds,Overview,ProductionYear,PremiereDate,CommunityRating`,
    ).catch(() => ({ status: 0, data: {} })),
  ]);
  if (!library.connected) return { items: [], owned: new Set() };
  const history =
    historyResponse.status >= 200 && historyResponse.status < 300
      ? (historyResponse.data?.Items || []).map(mapEmbyItem)
      : [];
  const owned = new Set(library.items.flatMap((item) => [...mediaIdentities(item)])),
    isOwned = createOwnedMatcher(library.items);
  const candidates = new Map();
  for (const seed of recommendationSeeds(history, library.items).slice(0, 8)) {
    const response = await embyApi(
      `/Items/${encodeURIComponent(seed.item.id)}/Similar?UserId=${encodeURIComponent(userId)}&Limit=10&Fields=ProviderIds,Overview,ProductionYear,PremiereDate,CommunityRating`,
    ).catch(() => ({ status: 0, data: {} }));
    if (response.status < 200 || response.status >= 300) continue;
    for (const raw of response.data?.Items || []) {
      const item = mapEmbyItem(raw),
        identity = item.identity;
      if (!identity || isOwned(item)) continue;
      if ((item.kind === 'movie' && !item.tmdbId) || (item.kind === 'series' && !item.tvdbId)) continue;
      if (!candidates.has(identity)) candidates.set(identity, { ...item, reason: seed.reason });
    }
  }
  return { items: [...candidates.values()].slice(0, limit), owned };
}
function rasterImageType(data) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (data.length >= 6 && ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii')))
    return 'image/gif';
  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  return null;
}
function proxyEmbyImage(req, res, id) {
  if (!EMBY_URL || !EMBY_API_KEY) return json(res, 404, { error: 'Image unavailable' });
  const target = new url.URL(
    `/Items/${encodeURIComponent(id)}/Images/Primary?maxWidth=500&quality=88`,
    EMBY_URL,
  );
  let transport;
  try {
    transport = upstreamTransport(target, 'Emby');
  } catch {
    return json(res, 502, { error: 'Image unavailable' });
  }
  const upstream = transport.request(
    target,
    { method: 'GET', timeout: 7000, headers: { 'X-Emby-Token': EMBY_API_KEY } },
    (r) => {
      if ((r.statusCode || 0) < 200 || (r.statusCode || 0) >= 300) {
        r.resume();
        return json(res, 404, { error: 'Image unavailable' });
      }
      collectUpstreamBuffer(r, 'Emby image').then(
        (data) => {
          if (res.writableEnded) return;
          const contentType = rasterImageType(data);
          if (!contentType) return json(res, 502, { error: 'Image unavailable' });
          res.writeHead(200, {
            ...securityHeaders,
            'content-type': contentType,
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
            'cache-control': 'private, max-age=86400',
          });
          res.end(data);
        },
        () => {
          if (!res.headersSent) json(res, 404, { error: 'Image unavailable' });
        },
      );
    },
  );
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent) json(res, 404, { error: 'Image unavailable' });
  });
  upstream.end();
}
function qbitRequest(endpoint, method = 'GET', form = '', connection = qbitConnection, cookie = qbitCookie) {
  return new Promise((resolve, reject) => {
    const target = new url.URL(endpoint, connection.url);
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      referer: `${target.protocol}//${target.host}/`,
    };
    if (form) headers['content-length'] = String(Buffer.byteLength(form));
    if (cookie) headers.cookie = cookie;
    const req = upstreamTransport(target, 'qBittorrent').request(
      target,
      { method, timeout: 7000, headers },
      (r) => {
        collectUpstream(r, 'qBittorrent').then((data) => {
          let parsed = data;
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {}
          const rawCookies = r.headers['set-cookie'],
            cookieRows = Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : [];
          const responseCookie =
            (r.statusCode || 0) >= 200 && (r.statusCode || 0) < 300
              ? cookieRows.map((x) => x.split(';')[0]).join('; ')
              : '';
          resolve({ status: r.statusCode || 0, data: parsed, cookie: responseCookie });
        }, reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('qBittorrent timed out')));
    req.on('error', reject);
    if (form) req.write(form);
    req.end();
  });
}
function qbitLoginAccepted(login) {
  return (
    login.status >= 200 &&
    login.status < 300 &&
    Boolean(login.cookie) &&
    (login.status === 204 || /^ok\.?$/i.test(String(login.data || '').trim()))
  );
}
async function qbit(endpoint, method = 'GET', form = '', retry = true) {
  if (!qbitConnection.url) return { status: 503, data: null, cookie: '' };
  const result = await qbitRequest(endpoint, method, form);
  if (result.cookie) qbitCookie = result.cookie;
  if (![401, 403].includes(result.status) || !retry || !qbitConnection.username || !qbitConnection.password)
    return result;
  if (!qbitLoginPromise)
    qbitLoginPromise = qbitRequest(
      '/api/v2/auth/login',
      'POST',
      formEncode({ username: qbitConnection.username, password: qbitConnection.password }),
      qbitConnection,
      '',
    ).finally(() => {
      qbitLoginPromise = null;
    });
  const login = await qbitLoginPromise;
  if (!qbitLoginAccepted(login)) return result;
  qbitCookie = login.cookie;
  const retried = await qbitRequest(endpoint, method, form, qbitConnection, qbitCookie);
  if (retried.cookie) qbitCookie = retried.cookie;
  return retried;
}

async function qbitCompatibilitySnapshot(connection) {
  if (!connection.url) return qBittorrentCompatibility({ authenticated: false });
  let cookie = '';
  let version = await qbitRequest('/api/v2/app/version', 'GET', '', connection, cookie);
  if ([401, 403].includes(version.status)) {
    const login = await qbitRequest(
      '/api/v2/auth/login',
      'POST',
      formEncode({ username: connection.username, password: connection.password }),
      connection,
      '',
    );
    if (!qbitLoginAccepted(login)) return qBittorrentCompatibility({ authenticated: false });
    cookie = login.cookie;
    version = await qbitRequest('/api/v2/app/version', 'GET', '', connection, cookie);
  }
  if (version.status < 200 || version.status >= 300)
    return qBittorrentCompatibility({ authenticated: false });
  const [preferences, queue] = await Promise.all([
    qbitRequest('/api/v2/app/preferences', 'GET', '', connection, cookie),
    qbitRequest('/api/v2/torrents/info?limit=200', 'GET', '', connection, cookie),
  ]);
  return qBittorrentCompatibility({
    authenticated: true,
    version: String(version.data || ''),
    preferences: preferences.status >= 200 && preferences.status < 300 ? preferences.data : null,
    queue: queue.status >= 200 && queue.status < 300 && Array.isArray(queue.data) ? queue.data : null,
  });
}
function formEncode(values) {
  return Object.entries(values)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}
const { downloadSnapshot, publicDownloads, downloadAction, downloadTarget } =
  require('./lib/download-queue').createDownloads({
    services,
    api,
    qbit,
    formEncode,
    readOnly: process.env.PROVISIONARR_DOWNLOADS_READ_ONLY === 'true',
  });
async function activity() {
  const [s, r] = await Promise.all([
    api(services.sonarr, '/api/v3/history?page=1&pageSize=40&sortKey=date&sortDirection=descending'),
    api(services.radarr, '/api/v3/history?page=1&pageSize=40&sortKey=date&sortDirection=descending'),
  ]);
  const map = (rows, service) =>
    rows.map((x) => ({
      id: `${service.id}-${x.id}`,
      service: service.label,
      title: x.sourceTitle || 'Unknown release',
      date: x.date,
      event: x.eventType,
      status:
        x.eventType === 'downloadFolderImported'
          ? 'available'
          : x.eventType === 'grabbed'
            ? 'downloading'
            : x.eventType,
      quality: x.quality?.quality?.name || '',
      downloadClient: x.data?.downloadClientName || x.data?.downloadClient || '',
      error: x.data?.message || x.data?.errorMessage || '',
    }));
  return {
    events: [...map(s.data?.records || [], services.sonarr), ...map(r.data?.records || [], services.radarr)]
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 80),
  };
}
function titleFrom(item) {
  return item.title || item.artistName || item.authorName || 'Untitled';
}
function imageFrom(item) {
  return (
    arrDiscoveryImage({ remotePoster: item.remotePoster }, 'poster') ||
    arrDiscoveryImage({ ...item, remotePoster: item.remoteCover }, 'poster')
  );
}
function mediaType(item, service) {
  return service?.type === 'series' || item?.kind === 'series' || item?.serviceId === 'sonarr'
    ? 'series'
    : 'movie';
}
function mediaIdentity(item, service) {
  const type = mediaType(item, service),
    identities = mediaIdentities(item, service),
    preferred = type === 'series' ? 'tvdb' : 'tmdb';
  const provider =
    [...identities].find((identity) => identity.startsWith(`${type}:${preferred}:`)) ||
    identities.values().next().value;
  if (provider) return provider;
  if (item?.embyId) return `${type}:emby:${item.embyId}`;
  const arrId = item?.arrId || item?.id;
  return arrId !== undefined && arrId !== null && String(arrId) !== '' ? `${type}:arr:${arrId}` : null;
}
function mapMedia(item, service) {
  const kind = mediaType(item, service);
  return {
    id: kind === 'series' ? item.tvdbId || item.tvmazeId || item.id : item.tmdbId || item.id,
    arrId: item.id,
    identity: mediaIdentity(item, service),
    kind,
    service: service.label,
    serviceId: service.id,
    title: titleFrom(item),
    year: item.year || item.firstYear || null,
    releaseDate: item.digitalRelease || item.physicalRelease || item.inCinemas || item.firstAired || null,
    rating: Number.isFinite(Number(item.ratings?.value || item.rating || item.communityRating))
      ? Number(item.ratings?.value || item.rating || item.communityRating)
      : null,
    overview: item.overview || 'Ready to request.',
    poster: imageFrom(item),
    tvdbId: item.tvdbId,
    tvmazeId: item.tvmazeId,
    tmdbId: item.tmdbId,
    imdbId: item.imdbId,
    seasons: item.seasons || [],
  };
}
function catalogOptions(query = {}) {
  const type = ['movie', 'series'].includes(query.type) ? query.type : null,
    sort = ['title', 'dateAdded', 'releaseYear', 'rating'].includes(query.sort) ? query.sort : 'title',
    page = Math.max(1, Math.min(10000, Number.parseInt(query.page, 10) || 1)),
    pageSize = Math.max(4, Math.min(48, Number.parseInt(query.pageSize, 10) || 24));
  return {
    type,
    sort,
    page,
    pageSize,
    includeUpcoming: query.upcoming === '1' || query.upcoming === true || query.includeUpcoming === true,
    region: /^[A-Z]{2}$/.test(String(query.region || '')) ? query.region : 'US',
    provider: /^[1-9]\d{0,6}$/.test(String(query.provider || '')) ? Number(query.provider) : null,
    genre: /^[1-9]\d{0,6}$/.test(String(query.genre || '')) ? Number(query.genre) : null,
  };
}
function releaseState(item, now = Date.now()) {
  const value = Date.parse(item?.releaseDate || '');
  if (!Number.isFinite(value)) return 'unknown';
  return value > now ? 'upcoming' : 'released';
}
function releasedFirst(items, includeUpcoming = false) {
  return items.filter((item) => includeUpcoming || releaseState(item) !== 'upcoming');
}
function pageRows(items, { page, pageSize }) {
  const total = items.length,
    start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    hasMore: start + pageSize < total,
  };
}
function sortLibrary(items, sort) {
  const compareText = (a, b) =>
      String(a || '').localeCompare(String(b || ''), undefined, { sensitivity: 'base' }),
    date = (value) => {
      const parsed = Date.parse(value || '');
      return Number.isFinite(parsed) ? parsed : -Infinity;
    };
  return [...items].sort((left, right) => {
    if (sort === 'dateAdded')
      return date(right.dateCreated) - date(left.dateCreated) || compareText(left.title, right.title);
    if (sort === 'releaseYear')
      return (
        Number(right.year || -Infinity) - Number(left.year || -Infinity) ||
        compareText(left.title, right.title)
      );
    if (sort === 'rating')
      return (
        Number(right.rating ?? -Infinity) - Number(left.rating ?? -Infinity) ||
        compareText(left.title, right.title)
      );
    return compareText(left.title, right.title);
  });
}

const TITLE_ALIASES = new Map([['southpark', 'south park']]);
const NUMBER_WORDS = new Map([
  ['zero', 0],
  ['one', 1],
  ['two', 2],
  ['three', 3],
  ['four', 4],
  ['five', 5],
  ['six', 6],
  ['seven', 7],
  ['eight', 8],
  ['nine', 9],
  ['ten', 10],
]);
const ORDINAL_WORDS = new Map([
  ['zeroth', 0],
  ['first', 1],
  ['second', 2],
  ['third', 3],
  ['fourth', 4],
  ['fifth', 5],
  ['sixth', 6],
  ['seventh', 7],
  ['eighth', 8],
  ['ninth', 9],
  ['tenth', 10],
]);

function normalizeTitle(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function titleKey(value) {
  return normalizeTitle(value).replace(/ /g, '');
}

function canonicalTitle(value) {
  const normalized = normalizeTitle(value);
  return TITLE_ALIASES.get(titleKey(normalized)) || normalized;
}
function editDistance(a, b) {
  const left = titleKey(a),
    right = titleKey(b);
  if (!left) return right.length;
  if (!right) return left.length;
  const row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const previous = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
      diagonal = previous;
    }
  }
  return row[right.length];
}

function parseSeasonNumber(value) {
  const text = normalizeTitle(value);
  const numeric = text.match(/(?:season|series|s)\s*0?(\d{1,2})\b/i);
  if (numeric) return Number(numeric[1]);
  const ordinal = text.match(
    /(?:season|series)\s+(zeroth|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/i,
  );
  if (ordinal) return ORDINAL_WORDS.get(ordinal[1]);
  const before = text.match(
    /\b(zeroth|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season\b/i,
  );
  if (before) return ORDINAL_WORDS.get(before[1]);
  const word = text.match(/\bseason\s+(zero|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  return word ? NUMBER_WORDS.get(word[1]) : null;
}

function parseMediaQuery(input) {
  const original = String(input || '').trim();
  let text = normalizeTitle(original);
  text = text.replace(
    /^(?:can you tell me if|can i|could i|would i|is it possible to|please tell me if)\b/,
    ' ',
  );
  const seasonNumber = parseSeasonNumber(text);
  const seasonPattern =
    /\b(?:season|series)\s+(?:0?\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+of)?\b|\b(?:s\s*0?\d{1,2})\b|\b(?:the\s+)?(?:zeroth|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season(?:\s+of)?\b/g;
  text = text.replace(seasonPattern, ' ');
  text = text.replace(/\b(?:the|a|an)\s+season\s+of\b/g, ' ');
  text = text.replace(/\b(?:can|could|would|should)\s+(?:i|we)\s+(?:download|get|fetch|watch)\b/g, ' ');
  text = text.replace(/\b(?:download|fetch|request|add|get|find|search|look\s+for|look)\b/g, ' ');
  text = text.replace(/\b(?:me|movie|film|show|series|tv|please|it|this|that)\b/g, ' ');
  text = text.replace(/\b(?:from|in)\s+(?:the\s+)?(?:discover|library|lists?)\b/g, ' ');
  text = text.replace(/\b(?:of|for|to|could|be|downloaded|available|tell|if)\b/g, ' ');
  const title = text
    .replace(/[^a-z0-9]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const canonical = canonicalTitle(title);
  const mediaType =
    seasonNumber !== null || /\b(?:show|series|tv|episode|season)\b/i.test(original)
      ? 'series'
      : /\b(?:movie|film)\b/i.test(original)
        ? 'movie'
        : null;
  return {
    original,
    title,
    canonicalTitle: canonical,
    seasonNumber,
    isSeasonRequest: seasonNumber !== null,
    mediaType,
  };
}

function mediaMatchScore(item, parsed) {
  const candidate = normalizeTitle(item.title);
  const candidateCanonical = canonicalTitle(candidate);
  const query = normalizeTitle(parsed.canonicalTitle || parsed.title);
  const queryKey = titleKey(query);
  const candidateKey = titleKey(candidateCanonical);
  if (!query) return 0;
  if (candidateCanonical === query) return 1000;
  if (candidateKey === queryKey) return 950;
  if (candidateCanonical.startsWith(query) || candidateKey.startsWith(queryKey)) return 700;
  if (candidateCanonical.includes(query) || candidateKey.includes(queryKey)) return 500;
  const words = query.split(' ').filter(Boolean);
  if (words.length && words.every((word) => candidateCanonical.includes(word))) return 300;
  const distance = editDistance(candidateCanonical, query),
    allowed = Math.max(1, Math.floor(Math.max(candidateKey.length, queryKey.length) * 0.2));
  return distance <= allowed ? 250 - distance * 20 : 0;
}

function rankMediaResults(items, parsed) {
  const best = new Map();
  for (const item of items) {
    const score = mediaMatchScore(item, parsed);
    if (!score) continue;
    const key = `${item.serviceId}:${item.tvdbId || item.tmdbId || item.arrId || titleKey(item.title)}`;
    const previous = best.get(key);
    if (!previous || score > previous.score) best.set(key, { item, score });
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score || String(a.item.title).localeCompare(String(b.item.title)))
    .map((x) => x.item);
}

function seasonDetails(item, seasonNumber) {
  if (seasonNumber === null || seasonNumber === undefined || item.kind !== 'series') return item;
  const season = (item.seasons || []).find((x) => Number(x.seasonNumber) === Number(seasonNumber));
  return {
    ...item,
    seasonNumber: Number(seasonNumber),
    seasonTitle: `Season ${Number(seasonNumber)}`,
    missingEpisodeIds:
      season?.statistics?.episodeFileCount || season?.statistics?.totalEpisodeCount ? [] : undefined,
  };
}

async function settings(service) {
  const [roots, profiles] = await Promise.all([
    api(service, '/api/v3/rootfolder'),
    api(service, '/api/v3/qualityprofile'),
  ]);
  const preferred =
    service.id === 'sonarr' ? runtimeSettings.tvQualityProfileId : runtimeSettings.movieQualityProfileId;
  const profile = (profiles.data || []).find((x) => x.id === Number(preferred)) || profiles.data?.[0];
  return {
    rootFolderPath: roots.data?.[0]?.path || '',
    qualityProfileId: profile?.id || 1,
    qualityProfileName: profile?.name || 'Default',
  };
}
async function integrationStatus() {
  const result = {
    checkedAt: new Date().toISOString(),
    services: [],
    indexers: [],
    alerts: [],
    qbittorrent: { connected: false },
  };
  for (const s of Object.values(services)) {
    if (s.id === 'prowlarr') continue;
    const entry = {
      id: s.id,
      label: s.label,
      ok: false,
      version: null,
      downloadClient: null,
      rootFolder: null,
      qualityProfile: null,
    };
    try {
      const r = await api(s, '/api/v3/system/status');
      entry.ok = r.status >= 200 && r.status < 300;
      entry.version = r.data?.version || null;
    } catch {}
    try {
      const r = await api(s, '/api/v3/downloadclient');
      const clients = Array.isArray(r.data) ? r.data : [];
      entry.downloadClient = clients.find((x) => x.enable !== false)?.name || null;
      entry.downloadClientConfigured = clients.filter((x) => x.enable !== false).length > 0;
      const t = await api(s, '/api/v3/downloadclient/testall', 'POST');
      entry.downloadClientValid = Array.isArray(t.data) ? t.data.every((x) => x.isValid) : false;
    } catch {
      entry.downloadClientConfigured = false;
      entry.downloadClientValid = false;
    }
    try {
      const r = await api(s, '/api/v3/rootfolder');
      entry.rootFolder = r.data?.[0]?.path || null;
    } catch {}
    try {
      const r = await api(s, '/api/v3/qualityprofile');
      entry.qualityProfile = r.data?.[0]?.name || null;
    } catch {}
    result.services.push(entry);
  }
  const p = services.prowlarr;
  const prow = { id: 'prowlarr', label: 'Prowlarr', ok: false, version: null };
  try {
    const r = await api(p, p.system);
    prow.ok = r.status >= 200 && r.status < 300;
    prow.version = r.data?.version || null;
  } catch {}
  try {
    const r = await api(p, p.indexers);
    result.indexers = (Array.isArray(r.data) ? r.data : []).map((x) => ({
      id: x.id,
      name: x.name,
      enable: x.enable !== false,
      protocol: x.protocol || 'torrent',
      implementation: x.implementation || '',
    }));
  } catch {}
  result.services.push(prow);
  try {
    const q = await qbit('/api/v2/transfer/info');
    result.qbittorrent = {
      connected: q.status >= 200 && q.status < 300,
      connectionStatus: q.data?.connection_status || null,
      downloadSpeed: q.data?.dl_info_speed || 0,
      uploadSpeed: q.data?.up_info_speed || 0,
    };
  } catch {}
  return result;
}

function orchestrationLabel(service) {
  return (
    { sonarr: 'Sonarr', radarr: 'Radarr', prowlarr: 'Prowlarr' }[service.id] || service.label || service.id
  );
}
function orchestrationString(value, fallback = '', limit = 160) {
  return String(value ?? fallback).slice(0, limit);
}
function orchestrationNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
async function orchestrationResource(service, endpoint, warnings, label) {
  try {
    const response = await api(service, endpoint);
    if (response.status < 200 || response.status >= 300) {
      warnings.push(`${label} could not be read.`);
      return null;
    }
    return response.data;
  } catch {
    warnings.push(`${label} could not be read.`);
    return null;
  }
}
async function orchestrationServiceInventory(service) {
  const warnings = [],
    label = orchestrationLabel(service);
  const [status, roots, profiles, clients, media, download] = await Promise.all([
    orchestrationResource(service, '/api/v3/system/status', warnings, `${label} status`),
    orchestrationResource(service, '/api/v3/rootfolder', warnings, `${label} root folders`),
    orchestrationResource(service, '/api/v3/qualityprofile', warnings, `${label} quality profiles`),
    orchestrationResource(service, '/api/v3/downloadclient', warnings, `${label} download clients`),
    orchestrationResource(
      service,
      arrOrchestrator.ENDPOINTS.mediaManagement,
      warnings,
      `${label} media handling settings`,
    ),
    orchestrationResource(
      service,
      arrOrchestrator.ENDPOINTS.downloadHandling,
      warnings,
      `${label} download handling settings`,
    ),
  ]);
  const current =
    media && download
      ? {
          mediaManagement: {
            renameFiles:
              service.id === 'sonarr' ? media.renameEpisodes === true : media.renameMovies === true,
            replaceIllegalCharacters: media.replaceIllegalCharacters === true,
            importExtraFiles: media.importExtraFiles === true,
          },
          downloadHandling: {
            completedDownloadHandling: download.enableCompletedDownloadHandling === true,
            removeCompletedDownloads: download.removeCompletedDownloads === true,
          },
        }
      : null;
  const inventory = {
    id: service.id,
    label,
    connected: Boolean(status),
    version: status ? orchestrationString(status.version, '', 40) || null : null,
    rootFolders: (Array.isArray(roots) ? roots : []).map((root) => ({
      id: orchestrationNumber(root.id),
      path: orchestrationString(root.path, '', 1024),
      freeSpace: orchestrationNumber(root.freeSpace),
      accessible: root.accessible !== false,
    })),
    qualityProfiles: (Array.isArray(profiles) ? profiles : []).map((profile) => ({
      id: orchestrationNumber(profile.id),
      name: orchestrationString(profile.name, 'Unnamed profile', 120),
      upgradeAllowed: profile.upgradeAllowed !== false,
      cutoff: orchestrationNumber(profile.cutoff),
    })),
    downloadClients: (Array.isArray(clients) ? clients : []).map((client) => ({
      id: orchestrationNumber(client.id),
      name: orchestrationString(client.name, 'Unnamed client', 120),
      enabled: client.enable !== false,
      implementation: orchestrationString(client.implementation, '', 120),
      protocol: orchestrationString(client.protocol, '', 40),
      priority: orchestrationNumber(client.priority),
      removeCompletedDownloads: client.removeCompletedDownloads === true,
      removeFailedDownloads: client.removeFailedDownloads === true,
    })),
    warnings,
    current,
  };
  inventory.compatibility = orchestrationCompatibility(inventory);
  return inventory;
}

function orchestrationCompatibility(service) {
  const enabledClients = service.downloadClients.filter((client) => client.enabled);
  const checks = [
    {
      id: 'connection',
      label: 'Service connection',
      ok: service.connected,
      message: service.connected
        ? `Connected to ${service.label} ${service.version || ''}`.trim()
        : 'Provisionarr could not authenticate to this service.',
    },
    {
      id: 'settings',
      label: 'Supported settings API',
      ok: Boolean(service.current),
      message: service.current
        ? 'The allowlisted v3 settings endpoints are available.'
        : 'The allowlisted v3 settings endpoints could not be read.',
    },
    {
      id: 'root-folder',
      label: 'Library location',
      ok: service.rootFolders.some((root) => root.path && root.accessible),
      message: service.rootFolders.some((root) => root.path && root.accessible)
        ? 'An accessible root folder is configured.'
        : 'Add an accessible root folder in this service.',
    },
    {
      id: 'quality-profile',
      label: 'Quality profile',
      ok: service.qualityProfiles.length > 0,
      message: service.qualityProfiles.length
        ? 'At least one quality profile is available.'
        : 'Add a quality profile in this service.',
    },
    {
      id: 'download-client',
      label: 'Download client',
      ok: enabledClients.length > 0,
      message: enabledClients.length
        ? `${enabledClients[0].name} is enabled.`
        : 'Add and enable a download client.',
    },
  ];
  const ready = checks.every((check) => check.ok);
  return {
    ready,
    state: ready ? 'ready' : service.connected ? 'needs_configuration' : 'unavailable',
    summary: ready
      ? 'Ready for guided management.'
      : service.connected
        ? 'Connected, but setup needs attention.'
        : 'Connection required.',
    checks,
  };
}

async function prowlarrServiceInventory(service = services.prowlarr) {
  const warnings = [],
    label = 'Prowlarr';
  const [status, healthRows, indexers, applications] = await Promise.all([
    orchestrationResource(service, service.system, warnings, `${label} status`),
    orchestrationResource(service, service.health, warnings, `${label} health`),
    orchestrationResource(service, service.indexers, warnings, `${label} indexers`),
    orchestrationResource(service, '/api/v1/applications', warnings, `${label} applications`),
  ]);
  const compatibility = prowlarrCompatibility({
    status: status ? { authenticated: true } : null,
    health: healthRows,
    indexers,
    applications,
  });
  return {
    id: 'prowlarr',
    label,
    connected: Boolean(status),
    version: orchestrationString(status?.version, '', 80) || null,
    warnings,
    compatibility,
  };
}

async function prowlarrApplicationSnapshot() {
  const [applications, schemas] = await Promise.all([
    api(services.prowlarr, '/api/v1/applications'),
    api(services.prowlarr, '/api/v1/applications/schema'),
  ]);
  if (applications.status < 200 || applications.status >= 300 || !Array.isArray(applications.data))
    throw Object.assign(new Error('Prowlarr application links could not be read.'), {
      statusCode: 422,
      code: 'PROWLARR_APPLICATIONS_UNAVAILABLE',
    });
  if (schemas.status < 200 || schemas.status >= 300 || !Array.isArray(schemas.data))
    throw Object.assign(new Error('Prowlarr application templates could not be read.'), {
      statusCode: 422,
      code: 'PROWLARR_SCHEMAS_UNAVAILABLE',
    });
  return { applications: applications.data, schemas: schemas.data };
}

function prowlarrLinkChoices(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw Object.assign(new Error('Prowlarr link choices are invalid.'), {
      statusCode: 400,
      code: 'PROWLARR_LINKS_INVALID',
    });
  const source = body,
    allowed = new Set(['prowlarrUrl', 'sonarrUrl', 'radarrUrl', 'syncLevel']);
  if (Object.keys(source).some((key) => !allowed.has(key)))
    throw Object.assign(new Error('Prowlarr link choices contain an unsupported field.'), {
      statusCode: 400,
      code: 'PROWLARR_LINKS_INVALID',
    });
  return {
    prowlarrUrl: normalizeOrchestrationUrl(source.prowlarrUrl || services.prowlarr.url),
    sonarrUrl: normalizeOrchestrationUrl(source.sonarrUrl || services.sonarr.url),
    radarrUrl: normalizeOrchestrationUrl(source.radarrUrl || services.radarr.url),
    syncLevel: String(source.syncLevel || 'fullSync'),
  };
}

async function previewProwlarrLinks(body, session) {
  const snapshot = await prowlarrApplicationSnapshot(),
    desired = prowlarrLinkChoices(body);
  const plan = prowlarrOrchestrator.preview(desired, snapshot, {
      sonarr: services.sonarr.key,
      radarr: services.radarr.key,
    }),
    planId = crypto.randomUUID(),
    expires = Date.now() + 10 * 60 * 1000;
  setBounded(
    prowlarrPlans,
    planId,
    { plan, userId: session.user.id, createdAt: Date.now(), expires, used: false },
    MAP_LIMITS.prowlarrPlans,
  );
  return {
    generatedAt: new Date().toISOString(),
    planId,
    expiresAt: new Date(expires).toISOString(),
    canApply: ORCHESTRATION_WRITES_ENABLED,
    plan: prowlarrOrchestrator.publicPlan(plan),
  };
}

async function qbittorrentServiceInventory(connection = qbitConnection) {
  try {
    const compatibility = await qbitCompatibilitySnapshot(connection);
    const connected =
      compatibility.checks.find((check) => check.id === 'authenticated_version')?.state === 'pass';
    return {
      id: 'qbittorrent',
      label: 'qBittorrent',
      connected,
      version: compatibility.version,
      warnings: connected ? [] : ['qBittorrent did not accept the connection.'],
      compatibility,
    };
  } catch (error) {
    console.error(`qBittorrent compatibility check failed: ${error.message}`);
    return {
      id: 'qbittorrent',
      label: 'qBittorrent',
      connected: false,
      version: null,
      warnings: ['qBittorrent could not be reached.'],
      compatibility: qBittorrentCompatibility({ authenticated: false }),
    };
  }
}

async function orchestrationInventory() {
  const [raw, supportServices] = await Promise.all([
    Promise.all(ORCHESTRATION_SERVICE_IDS.map((id) => orchestrationServiceInventory(services[id]))),
    Promise.all([prowlarrServiceInventory(), qbittorrentServiceInventory()]),
  ]);
  const current = {};
  const servicesInventory = raw.map(({ current: serviceCurrent, ...service }) => {
    if (serviceCurrent) current[service.id] = serviceCurrent;
    return service;
  });
  return {
    checkedAt: new Date().toISOString(),
    connections: publicOrchestrationConnections(),
    services: servicesInventory,
    supportServices,
    current,
  };
}

async function updateOrchestrationConnection(req, serviceId, body, session) {
  if (!API_KEY_CONNECTION_IDS.includes(serviceId))
    throw Object.assign(new Error('That service is not supported.'), {
      statusCode: 404,
      code: 'SERVICE_UNSUPPORTED',
    });
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw Object.assign(new Error('Connection details are invalid.'), {
      statusCode: 400,
      code: 'CONNECTION_INVALID',
    });
  const allowed = new Set(['url', 'apiKey']);
  if (Object.keys(body).some((key) => !allowed.has(key)))
    throw Object.assign(new Error('Connection details contain an unsupported field.'), {
      statusCode: 400,
      code: 'CONNECTION_INVALID',
    });
  const service = services[serviceId],
    serviceUrl = normalizeOrchestrationUrl(body.url || service.url);
  const submittedKey = body.apiKey === undefined ? '' : String(body.apiKey).trim();
  const apiKey = submittedKey
    ? normalizeOrchestrationKey(submittedKey)
    : normalizeOrchestrationKey(service.key);
  const candidate = { ...service, url: serviceUrl, key: apiKey };
  let status;
  try {
    status = await api(candidate, service.id === 'prowlarr' ? service.system : '/api/v3/system/status');
  } catch (error) {
    throw Object.assign(new Error(error.message), { statusCode: 422, code: 'CONNECTION_FAILED' });
  }
  if (status.status === 401 || status.status === 403)
    throw Object.assign(new Error(`${orchestrationLabel(service)} rejected the API key.`), {
      statusCode: 422,
      code: 'CONNECTION_AUTH_FAILED',
    });
  if (status.status < 200 || status.status >= 300)
    throw Object.assign(
      new Error(`${orchestrationLabel(service)} returned HTTP ${status.status || 'error'}.`),
      { statusCode: 422, code: 'CONNECTION_FAILED' },
    );
  const appName = String(status.data?.appName || '').toLowerCase();
  if (appName && !appName.includes(serviceId))
    throw Object.assign(
      new Error(`This URL identifies ${status.data.appName}, not ${orchestrationLabel(service)}.`),
      { statusCode: 422, code: 'CONNECTION_SERVICE_MISMATCH' },
    );
  const inventory =
    service.id === 'prowlarr'
      ? await prowlarrServiceInventory(candidate)
      : await orchestrationServiceInventory(candidate);
  saveOrchestrationConnection(service, candidate);
  audit(req, 'orchestration_connection_saved', { userId: session.user.id, service: serviceId });
  const { current, ...publicInventory } = inventory;
  return {
    ok: true,
    message: `${orchestrationLabel(service)} connected and saved.`,
    connection: publicOrchestrationConnection(service),
    service: publicInventory,
  };
}

async function updateQbittorrentConnection(req, body, session) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw Object.assign(new Error('Connection details are invalid.'), {
      statusCode: 400,
      code: 'CONNECTION_INVALID',
    });
  const allowed = new Set(['url', 'username', 'password']);
  if (Object.keys(body).some((key) => !allowed.has(key)))
    throw Object.assign(new Error('Connection details contain an unsupported field.'), {
      statusCode: 400,
      code: 'CONNECTION_INVALID',
    });
  const submittedUsername = body.username === undefined ? '' : String(body.username).trim(),
    submittedPassword = body.password === undefined ? '' : String(body.password);
  const candidate = {
    url: normalizeOrchestrationUrl(body.url || qbitConnection.url),
    username: submittedUsername
      ? normalizeQbittorrentUsername(submittedUsername)
      : normalizeQbittorrentUsername(qbitConnection.username),
    password: submittedPassword
      ? normalizeQbittorrentPassword(submittedPassword)
      : normalizeQbittorrentPassword(qbitConnection.password),
  };
  const inventory = await qbittorrentServiceInventory(candidate);
  if (!inventory.connected)
    throw Object.assign(new Error('qBittorrent rejected the connection details or could not be reached.'), {
      statusCode: 422,
      code: 'CONNECTION_AUTH_FAILED',
    });
  saveQbittorrentConnection(candidate);
  audit(req, 'orchestration_connection_saved', { userId: session.user.id, service: 'qbittorrent' });
  return {
    ok: true,
    message: 'qBittorrent connected and saved.',
    connection: publicQbittorrentConnection(),
    service: inventory,
  };
}
function bootstrapChoices(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw Object.assign(new Error('Fresh-stack choices are invalid.'), {
      statusCode: 400,
      code: 'BOOTSTRAP_INPUT_INVALID',
    });
  const allowed = new Set([
    'sonarrRoot',
    'radarrRoot',
    'qbittorrentUrl',
    'qbittorrentUsername',
    'qbittorrentPassword',
    'sonarrCategory',
    'radarrCategory',
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key)))
    throw Object.assign(new Error('Fresh-stack choices contain an unsupported field.'), {
      statusCode: 400,
      code: 'BOOTSTRAP_INPUT_INVALID',
    });
  return {
    sonarrRoot: body.sonarrRoot,
    radarrRoot: body.radarrRoot,
    qbittorrentUrl: body.qbittorrentUrl || qbitConnection.url,
    qbittorrentUsername: String(body.qbittorrentUsername || '').trim() || qbitConnection.username,
    qbittorrentPassword: String(body.qbittorrentPassword || '') || qbitConnection.password,
    sonarrCategory: body.sonarrCategory || 'tv-sonarr',
    radarrCategory: body.radarrCategory || 'radarr',
  };
}
async function currentBootstrapSnapshot() {
  const snapshot = {};
  for (const service of [services.sonarr, services.radarr]) {
    const [roots, clients, schemas] = await Promise.all([
      api(service, '/api/v3/rootfolder'),
      api(service, '/api/v3/downloadclient'),
      api(service, '/api/v3/downloadclient/schema'),
    ]);
    if ([roots, clients, schemas].some((response) => response.status < 200 || response.status >= 300))
      throw Object.assign(new Error(`${orchestrationLabel(service)} setup inventory is unavailable.`), {
        statusCode: 502,
        code: 'BOOTSTRAP_INVENTORY_UNAVAILABLE',
      });
    snapshot[service.id] = {
      rootFolders: Array.isArray(roots.data) ? roots.data : [],
      downloadClients: Array.isArray(clients.data) ? clients.data : [],
      downloadClientSchemas: Array.isArray(schemas.data) ? schemas.data : [],
    };
  }
  return snapshot;
}
async function previewBootstrapPlan(body, session) {
  const snapshot = await currentBootstrapSnapshot(),
    plan = arrBootstrapOrchestrator.preview(bootstrapChoices(body), snapshot),
    planId = crypto.randomUUID(),
    expires = Date.now() + 10 * 60 * 1000;
  setBounded(
    bootstrapPlans,
    planId,
    { plan, userId: session.user.id, createdAt: Date.now(), expires, used: false },
    MAP_LIMITS.bootstrapPlans,
  );
  return {
    generatedAt: new Date().toISOString(),
    planId,
    expiresAt: new Date(expires).toISOString(),
    canApply: ORCHESTRATION_WRITES_ENABLED,
    plan: arrBootstrapOrchestrator.publicPlan(plan),
  };
}
function createdResource(response) {
  return Array.isArray(response?.data) ? response.data[0] : response?.data;
}
function bootstrapRollbackResource(request, response) {
  if (request.method === 'PUT') {
    const original = request.original;
    if (
      !original ||
      typeof original !== 'object' ||
      Array.isArray(original) ||
      !Number.isInteger(Number(original.id))
    )
      throw new Error('The setup preview no longer has a valid rollback copy.');
    return {
      service: request.service,
      method: 'PUT',
      path: `${request.path.replace(/\/$/, '').replace(/\/\d+$/, '')}/${Number(original.id)}`,
      body: original,
    };
  }
  const created = createdResource(response),
    id = Number(created?.id);
  if (request.method !== 'POST' || !Number.isInteger(id) || id < 1)
    throw new Error(
      `${orchestrationLabel(services[request.service])} did not return the created resource identifier.`,
    );
  return {
    service: request.service,
    method: 'DELETE',
    path: `${request.path.replace(/\/$/, '')}/${id}`,
    body: null,
  };
}
async function applyBootstrapPlan(req, planId, session) {
  if (!ORCHESTRATION_WRITES_ENABLED)
    throw Object.assign(new Error('ARR changes are locked on this instance.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_LOCKED',
    });
  const record = bootstrapPlans.get(planId);
  if (!record || record.expires < Date.now() || record.used || record.userId !== session.user.id)
    throw Object.assign(new Error('This fresh-stack preview expired. Review the setup again.'), {
      statusCode: 409,
      code: 'PLAN_EXPIRED',
    });
  if (orchestrationApplyLocked)
    throw Object.assign(new Error('Another ARR change is already in progress.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_BUSY',
    });
  const requests = arrBootstrapOrchestrator.applicationRequests(record.plan);
  if (!requests.length) {
    record.used = true;
    return { ok: true, message: 'Sonarr and Radarr already match these setup choices.', changes: 0 };
  }
  orchestrationApplyLocked = true;
  const backup = {
    id: crypto.randomUUID(),
    kind: 'fresh_stack',
    createdAt: new Date().toISOString(),
    createdBy: session.user.id,
    status: 'created',
    planId,
    resources: [],
  };
  saveOrchestrationBackup(backup);
  const applied = [];
  try {
    for (const request of requests.filter((item) => item.path.startsWith('/api/v3/downloadclient'))) {
      const tested = await api(
        services[request.service],
        '/api/v3/downloadclient/test',
        'POST',
        request.body,
      );
      if (tested.status < 200 || tested.status >= 300)
        throw new Error(
          `${orchestrationLabel(services[request.service])} rejected the qBittorrent settings.`,
        );
    }
    for (const request of requests) {
      const response = await api(services[request.service], request.path, request.method, request.body);
      if (response.status < 200 || response.status >= 300)
        throw new Error(`${orchestrationLabel(services[request.service])} rejected a fresh-stack change.`);
      const rollback = bootstrapRollbackResource(request, response);
      backup.resources.push(rollback);
      applied.push(rollback);
      saveOrchestrationBackup(backup);
    }
    const verification = await currentBootstrapSnapshot(),
      mismatches = arrBootstrapOrchestrator.mismatchFields(record.plan, verification);
    if (mismatches.length) throw new Error(`Fresh-stack verification failed (${mismatches.join(', ')}).`);
    record.used = true;
    backup.status = 'applied';
    backup.appliedAt = new Date().toISOString();
    backup.verifiedAt = backup.appliedAt;
    saveOrchestrationBackup(backup);
    responseCache.clear();
    audit(req, 'fresh_stack_applied', {
      userId: session.user.id,
      backupId: backup.id,
      changes: record.plan.changes.length,
      verified: true,
    });
    return {
      ok: true,
      message: `Configured ${record.plan.changes.length} fresh-stack ${record.plan.changes.length === 1 ? 'item' : 'items'}.`,
      changes: record.plan.changes.length,
      backup: { id: backup.id, createdAt: backup.createdAt, status: backup.status },
    };
  } catch (error) {
    if (applied.length) {
      try {
        await restoreOrchestrationResources(applied);
        backup.status = 'automatically_rolled_back';
        backup.rolledBackAt = new Date().toISOString();
      } catch (rollbackError) {
        backup.status = 'rollback_failed';
        backup.rollbackError = rollbackError.message;
      }
    } else backup.status = 'failed';
    backup.error = error.message;
    saveOrchestrationBackup(backup);
    audit(req, 'fresh_stack_apply_failed', {
      userId: session.user.id,
      backupId: backup.id,
      status: backup.status,
    });
    throw error;
  } finally {
    orchestrationApplyLocked = false;
  }
}
async function currentOrchestrationSnapshot() {
  const current = {},
    resources = [];
  for (const service of [services.sonarr, services.radarr]) {
    const label = orchestrationLabel(service);
    const [media, download] = await Promise.all([
      api(service, '/api/v3/config/mediamanagement'),
      api(service, '/api/v3/config/downloadclient'),
    ]);
    if (media.status < 200 || media.status >= 300 || download.status < 200 || download.status >= 300)
      throw new Error(`${label} settings are unavailable.`);
    resources.push(
      { service: service.id, path: arrOrchestrator.ENDPOINTS.mediaManagement, body: media.data },
      { service: service.id, path: arrOrchestrator.ENDPOINTS.downloadHandling, body: download.data },
    );
    current[service.id] = {
      mediaManagement: {
        renameFiles:
          service.id === 'sonarr' ? media.data?.renameEpisodes === true : media.data?.renameMovies === true,
        replaceIllegalCharacters: media.data?.replaceIllegalCharacters === true,
        importExtraFiles: media.data?.importExtraFiles === true,
      },
      downloadHandling: {
        completedDownloadHandling: download.data?.enableCompletedDownloadHandling === true,
        removeCompletedDownloads: download.data?.removeCompletedDownloads === true,
      },
    };
  }
  return { current, resources };
}
async function currentOrchestrationSettings() {
  return (await currentOrchestrationSnapshot()).current;
}
function orchestrationBackupFile(id) {
  if (!/^[a-f0-9-]{36}$/.test(String(id))) throw new Error('Backup identifier is invalid.');
  return path.join(ORCHESTRATION_BACKUP_ROOT, `${id}.json`);
}
function saveOrchestrationBackup(backup) {
  fs.mkdirSync(ORCHESTRATION_BACKUP_ROOT, { recursive: true, mode: 0o700 });
  atomicWriteJson(orchestrationBackupFile(backup.id), backup);
  const files = fs
    .readdirSync(ORCHESTRATION_BACKUP_ROOT)
    .filter((name) => /^[a-f0-9-]{36}\.json$/.test(name))
    .map((name) => ({ name, mtime: fs.statSync(path.join(ORCHESTRATION_BACKUP_ROOT, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const old of files.slice(20))
    try {
      fs.unlinkSync(path.join(ORCHESTRATION_BACKUP_ROOT, old.name));
    } catch {}
}
function loadOrchestrationBackup(id) {
  return JSON.parse(fs.readFileSync(orchestrationBackupFile(id), 'utf8'));
}
function orchestrationBackups() {
  try {
    return fs
      .readdirSync(ORCHESTRATION_BACKUP_ROOT)
      .filter((name) => /^[a-f0-9-]{36}\.json$/.test(name))
      .map((name) => loadOrchestrationBackup(name.slice(0, -5)))
      .map(({ resources, ...backup }) => ({
        ...backup,
        resourceCount: Array.isArray(resources) ? resources.length : 0,
      }))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } catch {
    return [];
  }
}
function validateOrchestrationResources(resources) {
  if (!Array.isArray(resources) || !resources.length)
    throw new Error('Backup does not contain restorable settings.');
  for (const resource of resources) {
    const arrResource =
      ['sonarr', 'radarr'].includes(resource.service) &&
      Object.values(arrOrchestrator.ENDPOINTS).includes(resource.path) &&
      (resource.method === undefined || resource.method === 'PUT') &&
      resource.body &&
      typeof resource.body === 'object' &&
      !Array.isArray(resource.body);
    const bootstrapMethod = resource.method === 'PUT' || resource.method === 'DELETE',
      bootstrapBody =
        resource.method === 'DELETE'
          ? resource.body === null
          : resource.body && typeof resource.body === 'object' && !Array.isArray(resource.body);
    const bootstrapResource =
      ['sonarr', 'radarr'].includes(resource.service) &&
      bootstrapMethod &&
      /^\/api\/v3\/(?:rootfolder|downloadclient)\/[1-9]\d*$/.test(resource.path) &&
      bootstrapBody;
    const prowlarrMethod = resource.method === 'PUT' || resource.method === 'DELETE',
      prowlarrBody =
        resource.method === 'DELETE'
          ? resource.body === null
          : resource.body && typeof resource.body === 'object' && !Array.isArray(resource.body);
    const prowlarrResource =
      resource.service === 'prowlarr' &&
      prowlarrMethod &&
      /^\/api\/v1\/applications\/[1-9]\d*$/.test(resource.path) &&
      prowlarrBody;
    if (!arrResource && !bootstrapResource && !prowlarrResource)
      throw new Error('Backup contains an unsupported resource.');
  }
  return resources;
}
async function restoreOrchestrationResources(resources) {
  const restored = [];
  try {
    for (const resource of [...validateOrchestrationResources(resources)].reverse()) {
      const response = await api(
        services[resource.service],
        resource.path,
        resource.method || 'PUT',
        resource.body,
      );
      if (response.status < 200 || response.status >= 300)
        throw new Error(`${orchestrationLabel(services[resource.service])} rejected a rollback request.`);
      restored.push({ service: resource.service, path: resource.path });
    }
  } catch (error) {
    error.restoredResources = restored.length;
    throw error;
  }
  return restored;
}
function orchestrationRequestMatches(request, data) {
  return (
    request &&
    request.body &&
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.entries(request.body).every(([key, value]) => data[key] === value)
  );
}
async function applyOrchestrationPlan(req, planId, session) {
  if (!ORCHESTRATION_WRITES_ENABLED)
    throw Object.assign(new Error('ARR changes are locked on this instance.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_LOCKED',
    });
  const record = orchestrationPlans.get(planId);
  if (!record || record.expires < Date.now() || record.used || record.userId !== session.user.id)
    throw Object.assign(new Error('This change preview expired. Review the settings again.'), {
      statusCode: 409,
      code: 'PLAN_EXPIRED',
    });
  if (orchestrationApplyLocked)
    throw Object.assign(new Error('Another ARR change is already in progress.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_BUSY',
    });
  const requests = arrOrchestrator.applicationRequests(record.plan);
  if (!requests.length) return { ok: true, message: 'No changes were needed.', changes: 0 };
  orchestrationApplyLocked = true;
  let backup = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    createdBy: session.user.id,
    status: 'created',
    planId,
    resources: record.resources,
  };
  saveOrchestrationBackup(backup);
  const applied = [];
  try {
    const current = await currentOrchestrationSnapshot();
    backup.resources = current.resources;
    saveOrchestrationBackup(backup);
    for (const request of requests) {
      const original = current.resources.find(
        (resource) => resource.service === request.service && resource.path === request.path,
      );
      if (!original) throw new Error('The change preview no longer matches its backup.');
      const response = await api(services[request.service], request.path, 'PUT', {
        ...original.body,
        ...request.body,
      });
      if (response.status < 200 || response.status >= 300)
        throw new Error(`${orchestrationLabel(services[request.service])} rejected a settings change.`);
      applied.push(original);
    }
    for (const request of requests) {
      const verification = await api(services[request.service], request.path);
      if (
        verification.status < 200 ||
        verification.status >= 300 ||
        !orchestrationRequestMatches(request, verification.data)
      )
        throw new Error(
          `${orchestrationLabel(services[request.service])} did not retain a reviewed settings change.`,
        );
    }
    record.used = true;
    backup.status = 'applied';
    backup.appliedAt = new Date().toISOString();
    backup.verifiedAt = backup.appliedAt;
    saveOrchestrationBackup(backup);
    audit(req, 'orchestration_applied', {
      userId: session.user.id,
      backupId: backup.id,
      changes: record.plan.changes.length,
      verified: true,
    });
    return {
      ok: true,
      message: `Applied ${record.plan.changes.length} safe ${record.plan.changes.length === 1 ? 'change' : 'changes'}.`,
      changes: record.plan.changes.length,
      backup: { id: backup.id, createdAt: backup.createdAt, status: backup.status },
    };
  } catch (error) {
    if (backup) {
      if (applied.length) {
        try {
          await restoreOrchestrationResources(applied);
          backup.status = 'automatically_rolled_back';
          backup.rolledBackAt = new Date().toISOString();
        } catch (rollbackError) {
          backup.status = 'rollback_failed';
          backup.rollbackError = rollbackError.message;
        }
      } else backup.status = 'failed';
      backup.error = error.message;
      saveOrchestrationBackup(backup);
      audit(req, 'orchestration_apply_failed', {
        userId: session.user.id,
        backupId: backup.id,
        status: backup.status,
      });
    }
    throw error;
  } finally {
    orchestrationApplyLocked = false;
  }
}

async function applyProwlarrPlan(req, planId, session) {
  if (!ORCHESTRATION_WRITES_ENABLED)
    throw Object.assign(new Error('ARR changes are locked on this instance.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_LOCKED',
    });
  const record = prowlarrPlans.get(planId);
  if (!record || record.expires < Date.now() || record.used || record.userId !== session.user.id)
    throw Object.assign(new Error('This Prowlarr preview expired. Review the links again.'), {
      statusCode: 409,
      code: 'PLAN_EXPIRED',
    });
  if (orchestrationApplyLocked)
    throw Object.assign(new Error('Another ARR change is already in progress.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_BUSY',
    });
  const requests = prowlarrOrchestrator.applicationRequests(record.plan);
  if (!requests.length)
    return { ok: true, message: 'Prowlarr already has both application links.', changes: 0 };
  orchestrationApplyLocked = true;
  const backup = {
    id: crypto.randomUUID(),
    kind: 'prowlarr_applications',
    createdAt: new Date().toISOString(),
    createdBy: session.user.id,
    status: 'created',
    planId,
    resources: requests
      .filter((request) => request.original)
      .map((request) => ({
        service: 'prowlarr',
        method: 'PUT',
        path: `/api/v1/applications/${request.original.id}`,
        body: request.original,
      })),
  };
  saveOrchestrationBackup(backup);
  const applied = [];
  try {
    for (const request of requests) {
      const tested = await api(services.prowlarr, '/api/v1/applications/test', 'POST', request.body);
      if (tested.status < 200 || tested.status >= 300)
        throw new Error(
          `Prowlarr rejected the proposed ${orchestrationLabel(services[request.service])} link.`,
        );
    }
    for (const request of requests) {
      const response = await api(services.prowlarr, request.path, request.method, request.body);
      if (response.status < 200 || response.status >= 300)
        throw new Error(
          `Prowlarr rejected the ${orchestrationLabel(services[request.service])} application link.`,
        );
      if (request.method === 'POST') {
        const created = Array.isArray(response.data) ? response.data[0] : response.data,
          id = Number(created?.id);
        if (!Number.isInteger(id) || id < 1)
          throw new Error('Prowlarr created an application link without returning its identifier.');
        const rollback = {
          service: 'prowlarr',
          method: 'DELETE',
          path: `/api/v1/applications/${id}`,
          body: null,
        };
        backup.resources.push(rollback);
        applied.push(rollback);
        saveOrchestrationBackup(backup);
      } else {
        const rollback = backup.resources.find(
          (resource) => resource.path === request.path && resource.method === 'PUT',
        );
        if (!rollback) throw new Error('The Prowlarr change no longer matches its backup.');
        applied.push(rollback);
      }
    }
    const verification = await api(services.prowlarr, '/api/v1/applications');
    const mismatches = Array.isArray(verification.data)
      ? prowlarrOrchestrator.mismatchFields(record.plan, verification.data)
      : ['applications'];
    if (
      verification.status < 200 ||
      verification.status >= 300 ||
      !Array.isArray(verification.data) ||
      mismatches.length
    )
      throw new Error(`Prowlarr did not retain both reviewed application links (${mismatches.join(', ')}).`);
    record.used = true;
    backup.status = 'applied';
    backup.appliedAt = new Date().toISOString();
    backup.verifiedAt = backup.appliedAt;
    saveOrchestrationBackup(backup);
    responseCache.clear();
    audit(req, 'prowlarr_links_applied', {
      userId: session.user.id,
      backupId: backup.id,
      changes: record.plan.changes.length,
      verified: true,
    });
    return {
      ok: true,
      message: `Configured ${record.plan.changes.length} Prowlarr application ${record.plan.changes.length === 1 ? 'link' : 'links'}.`,
      changes: record.plan.changes.length,
      backup: { id: backup.id, createdAt: backup.createdAt, status: backup.status },
    };
  } catch (error) {
    if (applied.length) {
      try {
        await restoreOrchestrationResources(applied);
        backup.status = 'automatically_rolled_back';
        backup.rolledBackAt = new Date().toISOString();
      } catch (rollbackError) {
        backup.status = 'rollback_failed';
        backup.rollbackError = rollbackError.message;
      }
    } else backup.status = 'failed';
    backup.error = error.message;
    saveOrchestrationBackup(backup);
    audit(req, 'prowlarr_links_apply_failed', {
      userId: session.user.id,
      backupId: backup.id,
      status: backup.status,
    });
    throw error;
  } finally {
    orchestrationApplyLocked = false;
  }
}
async function rollbackOrchestrationBackup(req, id, session) {
  if (!ORCHESTRATION_WRITES_ENABLED)
    throw Object.assign(new Error('ARR changes are locked on this instance.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_LOCKED',
    });
  if (orchestrationApplyLocked)
    throw Object.assign(new Error('Another ARR change is already in progress.'), {
      statusCode: 409,
      code: 'ORCHESTRATION_BUSY',
    });
  const backup = loadOrchestrationBackup(id);
  orchestrationApplyLocked = true;
  try {
    const restored = await restoreOrchestrationResources(backup.resources);
    backup.status = 'rolled_back';
    backup.rolledBackAt = new Date().toISOString();
    backup.rolledBackBy = session.user.id;
    saveOrchestrationBackup(backup);
    audit(req, 'orchestration_rolled_back', {
      userId: session.user.id,
      backupId: id,
      resources: restored.length,
    });
    return {
      ok: true,
      message: 'The previous ARR settings were restored.',
      backup: { id, status: backup.status, rolledBackAt: backup.rolledBackAt },
    };
  } catch (error) {
    backup.status = 'rollback_failed';
    backup.rollbackFailedAt = new Date().toISOString();
    backup.rollbackError = error.message;
    backup.restoredResources = Number(error.restoredResources || 0);
    saveOrchestrationBackup(backup);
    audit(req, 'orchestration_rollback_failed', {
      userId: session.user.id,
      backupId: id,
      resources: backup.restoredResources,
    });
    throw Object.assign(error, { statusCode: 502, code: 'ROLLBACK_FAILED' });
  } finally {
    orchestrationApplyLocked = false;
  }
}
const { requestHistory } = require('./lib/request-history').createRequestHistory({
  loadRequests,
  writeRequests,
  services,
  api,
});
const {
  sendEmail,
  notificationFor,
  notificationInbox,
  notificationUnread,
  loadNotificationState,
  saveNotificationState,
  queueEmail,
  checkAdminAlerts,
  checkNotifications,
} = require('./lib/notifications').createNotifications({
  NOTIFICATION_STATE_FILE,
  requestHistory,
  loadUsers,
  diskStatus,
  adminAlerts,
  quotaStore,
  settings: () => runtimeSettings,
});
const RADARR_DISCOVERY_CANDIDATES =
  '/api/v3/importlist/movie?includeRecommendations=true&includeTrending=true&includePopular=true';
const RADARR_DISCOVERY_RETRY_DELAY_MS = 300;
const TV_DISCOVERY_UNAVAILABLE =
  'TV discovery is unavailable because no supported TV discovery provider is configured. Sonarr is not used as a discovery-candidate provider.';
const TVMAZE_ATTRIBUTION = 'Generic TV catalog data from TVmaze, licensed CC BY-SA.';
function tvmazeUrl() {
  const fixture = env('PROVISIONARR_TVMAZE_FIXTURE_URL', 'ARR_HOME_TVMAZE_FIXTURE_URL', '');
  if (!TVMAZE_FIXTURE_MODE || !fixture) return new url.URL(TVMAZE_FIXED_URL);
  const target = new url.URL(fixture);
  if (!isLoopbackHost(target.hostname)) throw new Error('TVmaze fixture URL must use loopback.');
  return target;
}
function tvmazeRequest() {
  return new Promise((resolve, reject) => {
    if (Date.now() < tvmazeBackoffUntil)
      return reject(
        Object.assign(new Error('TV catalog provider is backing off after rate limiting.'), {
          code: 'TVMAZE_BACKOFF',
        }),
      );
    let target;
    try {
      target = tvmazeUrl();
      target.searchParams.set('page', String(TVMAZE_PAGE));
    } catch (error) {
      return reject(error);
    }
    const transport = target.protocol === 'https:' ? https : http;
    const req = transport.request(
      target,
      { method: 'GET', timeout: 7000, headers: { accept: 'application/json' } },
      (response) => {
        const retry =
          Math.max(60, Math.min(900, Number.parseInt(response.headers['retry-after'], 10) || 60)) * 1000;
        if (response.statusCode === 429) {
          tvmazeBackoffUntil = Date.now() + retry;
          response.resume();
          return reject(
            Object.assign(new Error('TV catalog provider rate limited this generic request.'), {
              code: 'TVMAZE_RATE_LIMITED',
            }),
          );
        }
        collectUpstream(response, 'TVmaze').then((data) => {
          let parsed = [];
          try {
            parsed = JSON.parse(data);
          } catch {}
          if (response.statusCode < 200 || response.statusCode >= 300 || !Array.isArray(parsed))
            return reject(
              Object.assign(new Error('TV catalog provider is unavailable.'), { code: 'TVMAZE_UNAVAILABLE' }),
            );
          resolve(parsed);
        }, reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('TV catalog provider timed out')));
    req.on('error', reject);
    req.end();
  });
}
function tvmazeGenericPage() {
  return cachedAsync(`tvmaze-generic-page:${TVMAZE_PAGE}`, 10 * 60 * 1000, () => tvmazeRequest());
}
function safeTvmazePoster(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let target;
  try {
    target = new url.URL(value);
  } catch {
    return null;
  }
  return target.protocol === 'https:' &&
    target.hostname === 'static.tvmaze.com' &&
    !target.username &&
    !target.password &&
    !target.port &&
    !target.search &&
    !target.hash &&
    target.pathname.startsWith('/uploads/images/')
    ? target.toString()
    : null;
}
function tvmazeMedia(raw) {
  const tvmazeId = Number(raw?.id),
    tvdbId = Number(raw?.externals?.thetvdb);
  if (
    !Number.isInteger(tvmazeId) ||
    tvmazeId < 1 ||
    !Number.isInteger(tvdbId) ||
    tvdbId < 1 ||
    !String(raw?.name || '').trim()
  )
    return null;
  const item = {
    id: tvmazeId,
    tvmazeId,
    tvdbId,
    kind: 'series',
    service: 'TV',
    serviceId: 'sonarr',
    title: String(raw.name).trim().slice(0, 240),
    year: Number.parseInt(String(raw.premiered || '').slice(0, 4), 10) || null,
    releaseDate: raw.premiered || null,
    rating: Number.isFinite(Number(raw.rating?.average)) ? Number(raw.rating.average) : null,
    overview: String(raw.summary || '')
      .replace(/<[^>]*>/g, '')
      .trim()
      .slice(0, 2000),
    poster: safeTvmazePoster(raw.image?.medium),
    seasons: [],
  };
  return {
    ...item,
    identity: `series:tvmaze:${tvmazeId}`,
    identities: new Set([`series:tvmaze:${tvmazeId}`, `series:tvdb:${tvdbId}`]),
    reason: 'Generic TV catalog',
  };
}
async function sonarrLookupValidTvdb(tvdbId) {
  const response = await api(
    services.sonarr,
    `/api/v3/series/lookup?term=tvdb:${encodeURIComponent(tvdbId)}`,
  );
  return (
    response.status >= 200 &&
    response.status < 300 &&
    Array.isArray(response.data) &&
    response.data.some((row) => Number(row?.tvdbId) === Number(tvdbId))
  );
}
async function validateTvmazeCandidates(candidates) {
  const rows = Array(candidates.length),
    workers = Math.min(8, candidates.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < candidates.length) {
        const index = next++,
          item = candidates[index];
        rows[index] = (await sonarrLookupValidTvdb(item.tvdbId))
          ? { raw: { generic: true }, item, score: Number(item.rating || 0) }
          : null;
      }
    }),
  );
  return rows.filter(Boolean);
}
async function tvmazeDiscoverySource(options = {}) {
  if (!TVMAZE_ENABLED) return null;
  const [generic, library] = await Promise.all([
    tvmazeGenericPage(),
    api(services.sonarr, services.sonarr.library),
  ]);
  if (library.status < 200 || library.status >= 300) throw new Error('TV library validation is unavailable.');
  const owned = new Set(
    (Array.isArray(library.data) ? library.data : []).flatMap((item) =>
      [...mediaIdentities(item, services.sonarr), mediaIdentity(item, services.sonarr)].filter(Boolean),
    ),
  );
  const candidates = (Array.isArray(generic) ? generic : [])
    .map(tvmazeMedia)
    .filter(Boolean)
    .filter(
      (item) =>
        ![...item.identities].some((identity) => owned.has(identity)) &&
        (options.includeUpcoming || releaseState(item) !== 'upcoming'),
    );
  const rows = await validateTvmazeCandidates(candidates.slice(0, 40));
  return { service: services.sonarr, owned, rows, generic: true, attribution: TVMAZE_ATTRIBUTION };
}
async function radarrDiscoveryCandidates(service) {
  let response = await api(service, RADARR_DISCOVERY_CANDIDATES);
  if (response.status >= 500 && response.status < 600) {
    await new Promise((resolve) => setTimeout(resolve, RADARR_DISCOVERY_RETRY_DELAY_MS));
    response = await api(service, RADARR_DISCOVERY_CANDIDATES);
  }
  return response;
}
async function movieDiscoverySource(options = {}) {
  const service = services.radarr;
  const [candidates, library] = await Promise.all([
    radarrDiscoveryCandidates(service),
    api(service, service.library),
  ]);
  if (library.status < 200 || library.status >= 300)
    throw new Error(
      'Movie recommendations are unavailable because the connected Radarr service could not be reached.',
    );
  if (candidates.status < 200 || candidates.status >= 300)
    throw new Error(
      'Movie recommendations are unavailable because Radarr’s discovery provider returned an error. Your Radarr library is still connected.',
    );
  const owned = new Set(
    (Array.isArray(library.data) ? library.data : []).flatMap((item) =>
      [...mediaIdentities(item, service), mediaIdentity(item, service)].filter(Boolean),
    ),
  );
  const genreCounts = {};
  for (const item of Array.isArray(library.data) ? library.data : [])
    for (const genre of item.genres || []) genreCounts[genre] = (genreCounts[genre] || 0) + 1;
  const rows = (Array.isArray(candidates.data) ? candidates.data : [])
    .filter((item) => item.title && !item.isExisting && !item.isExcluded)
    .map((raw) => ({
      raw,
      item: mapMedia(raw, service),
      score:
        (raw.genres || []).reduce((total, genre) => total + (genreCounts[genre] || 0), 0) +
        (raw.isRecommendation ? 40 : 0) +
        (raw.isTrending ? 20 : 0) +
        (raw.isPopular ? 10 : 0) +
        Math.min(25, Number(raw.popularity || 0) / 10),
    }))
    .filter(
      (row) =>
        (options.includeUpcoming || releaseState(row.item) !== 'upcoming') &&
        row.item.identity &&
        !owned.has(row.item.identity),
    );
  return { service, owned, rows };
}
function discoveryCards(items, seen, limit, reason) {
  const selected = [];
  for (const item of items) {
    const key = item.identity;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    selected.push(mediaCard({ ...item, reason: item.reason || reason }));
    if (selected.length >= limit) break;
  }
  return selected;
}
function unavailableDiscoveryCatalog(message) {
  return {
    status: 'unavailable',
    message,
    rails: { inspired: [], trending: [], popular: [], newReleases: [] },
  };
}
function discoveryCatalog(source, inspired, isOwned, limit, label) {
  if (!source)
    return unavailableDiscoveryCatalog(
      `${label} recommendations are unavailable because the connected service could not be reached.`,
    );
  const rows = source.rows.filter((row) => !isOwned(row.item, source.service));
  if (source.generic) {
    const items = discoveryCards(
      rows.map((row) => row.item),
      new Set(),
      limit,
      'Generic TV catalog',
    );
    return {
      status: items.length ? 'ready' : 'empty',
      message: items.length
        ? ''
        : 'No validated, unowned TV candidates are available from the generic catalog right now.',
      generic: true,
      attribution: source.attribution,
      rails: { catalog: items, inspired: [], trending: [], popular: [], newReleases: [] },
    };
  }
  const seen = new Set(),
    type = source.service.type;
  const inspiredItems = inspired
    .filter((item) => mediaType(item) === type && !isOwned(item))
    .map((item) => ({ ...item, reason: item.reason || 'Inspired by your library' }));
  const ranked = [...rows].sort((a, b) => b.score - a.score).map((row) => row.item);
  const trending = rows
    .filter((row) => row.raw.isTrending)
    .sort((a, b) => Number(b.raw.popularity || 0) - Number(a.raw.popularity || 0))
    .map((row) => row.item);
  const popular = rows
    .filter((row) => row.raw.isPopular)
    .sort((a, b) => Number(b.raw.popularity || 0) - Number(a.raw.popularity || 0))
    .map((row) => row.item);
  const newReleases = [...rows]
    .sort(
      (a, b) =>
        Number(b.raw.year || 0) - Number(a.raw.year || 0) ||
        Number(b.raw.popularity || 0) - Number(a.raw.popularity || 0),
    )
    .map((row) => row.item);
  const rails = {
    inspired: discoveryCards([...inspiredItems, ...ranked], seen, limit, 'Inspired by your library'),
    trending: discoveryCards(trending, seen, limit, 'Trending now'),
    popular: discoveryCards(popular, seen, limit, 'Popular with viewers'),
    newReleases: discoveryCards(newReleases, seen, limit, 'New release'),
  };
  const count = Object.values(rails).reduce((total, items) => total + items.length, 0);
  const serviceLabel = source.service.label;
  return {
    status: count ? 'ready' : 'empty',
    message: count ? '' : `No unowned ${serviceLabel.toLowerCase()} recommendations are available right now.`,
    rails,
  };
}
async function collectDiscover(user = null, options = {}) {
  const settings = catalogOptions(options),
    limit = Math.max(4, Math.min(24, Number(runtimeSettings.discoveryLimit) || 12)),
    embyUserId = String(user?.preferences?.embyUserId || '');
  const [movieResult, tvResult, inspired, sharedLibrary] = await Promise.allSettled([
    movieDiscoverySource(settings),
    tvmazeDiscoverySource(settings),
    embyInspiredRecommendations(limit, embyUserId),
    embyLibrary(),
  ]);
  const movies = movieResult.status === 'fulfilled' ? movieResult.value : null;
  const tv = tvResult.status === 'fulfilled' ? tvResult.value : null;
  const personal = inspired.status === 'fulfilled' ? inspired.value : { items: [], owned: new Set() };
  const allOwned = new Set([...(movies?.owned || []), ...(tv?.owned || []), ...personal.owned]),
    recommendations = personal.items;
  const isOwned = createOwnedMatcher(
    sharedLibrary.status === 'fulfilled' ? sharedLibrary.value.items : [],
    allOwned,
  );
  const inventoryUnavailable = sharedLibrary.status === 'rejected',
    inventoryMessage =
      'Discover is unavailable while your Emby library cannot be checked. Try again when Emby is available.';
  const movieCatalog = inventoryUnavailable
      ? unavailableDiscoveryCatalog(inventoryMessage)
      : movies
        ? discoveryCatalog(movies, recommendations, isOwned, limit, 'Movie')
        : unavailableDiscoveryCatalog(
            movieResult.reason?.message ||
              'Movie recommendations are unavailable because the connected service could not be reached.',
          ),
    tvCatalog = inventoryUnavailable
      ? unavailableDiscoveryCatalog(inventoryMessage)
      : TVMAZE_ENABLED
        ? discoveryCatalog(tv, recommendations, isOwned, limit, 'TV')
        : unavailableDiscoveryCatalog(TV_DISCOVERY_UNAVAILABLE);
  const flatten = (rail) => [...movieCatalog.rails[rail], ...tvCatalog.rails[rail]];
  return {
    source: 'legacy',
    libraryChecked: sharedLibrary.status === 'fulfilled' && Boolean(sharedLibrary.value.connected),
    personalized: Boolean(embyUserId),
    type: settings.type,
    includeUpcoming: settings.includeUpcoming,
    movies: movieCatalog,
    tv: tvCatalog,
    inspired: flatten('inspired'),
    trending: flatten('trending'),
    popular: flatten('popular'),
    newReleases: flatten('newReleases'),
  };
}
const DISCOVERY_CATEGORIES = {
  traktTrending: 'Trending on Trakt',
  traktWatched: 'Most watched this week',
  trending: 'Trending now',
  popular: 'Popular with viewers',
  topRated: 'Top rated',
  newReleases: 'New releases',
  inspired: 'Inspired by your library',
  catalog: 'TV catalog',
};
const categorySnapshots = new Map();
function trimCategorySnapshots() {
  let bytes = 0;
  for (const [key, state] of categorySnapshots) {
    if (state.expires < Date.now() && !state.pending) {
      categorySnapshots.delete(key);
      continue;
    }
    bytes += state.bytes || 0;
  }
  for (const [key, state] of categorySnapshots) {
    if (categorySnapshots.size <= 64 && bytes <= 8 * 1024 * 1024) break;
    if (!state.pending) {
      categorySnapshots.delete(key);
      bytes -= state.bytes || 0;
    }
  }
}
async function categoryOwnership(settings, refresh = false) {
  const shared = await embyLibrary('', refresh).catch(() => null);
  if (!shared) return null;
  const service = settings.type === 'movie' ? services.radarr : services.sonarr;
  const library = await api(service, service.library).catch(() => null);
  if (!library || library.status < 200 || library.status >= 300 || !Array.isArray(library.data)) return null;
  const owned = library.data.map((item) => mapMedia(item, service));
  return createOwnedMatcher([...shared.items, ...owned]);
}
const arrDiscoveryMetadataCache = new Map(),
  arrDiscoveryMetadataPending = new Map(),
  arrDiscoveryMetadataQueue = [],
  arrDiscoveryBackoff = new Map();
let arrDiscoveryMetadataActive = 0,
  arrDiscoveryMetadataBytes = 0;
function arrDiscoveryImage(raw, coverType) {
  const values = (raw.images || [])
    .filter((image) => String(image.coverType).toLowerCase() === coverType)
    .flatMap((image) => [image.remoteUrl, image.url]);
  if (coverType === 'poster') values.push(raw.remotePoster);
  for (const value of values) {
    try {
      const target = new url.URL(value);
      if (
        target.protocol === 'https:' &&
        ['image.tmdb.org', 'artworks.thetvdb.com', 'thetvdb.com', 'static.tvmaze.com'].includes(
          target.hostname,
        ) &&
        !target.port &&
        !target.username &&
        !target.password &&
        !target.search &&
        !target.hash
      )
        return target.toString();
    } catch {}
  }
  return null;
}
function pumpArrDiscoveryMetadata() {
  while (arrDiscoveryMetadataActive < 2 && arrDiscoveryMetadataQueue.length) {
    const job = arrDiscoveryMetadataQueue.shift();
    arrDiscoveryMetadataActive++;
    Promise.resolve()
      .then(job.run)
      .then(job.resolve, job.reject)
      .finally(() => {
        arrDiscoveryMetadataActive--;
        pumpArrDiscoveryMetadata();
      });
  }
}
async function arrDiscoveryMetadata(candidate, type, deadline) {
  const service = type === 'movie' ? services.radarr : services.sonarr,
    id = type === 'movie' ? candidate.tmdbId : candidate.tvdbId;
  if (!/^[1-9]\d*$/.test(String(id || ''))) return null;
  const key = `${type}:${candidate.tmdbId}:${id}`,
    cached = arrDiscoveryMetadataCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  if (arrDiscoveryMetadataPending.has(key)) return arrDiscoveryMetadataPending.get(key);
  if (arrDiscoveryMetadataQueue.length >= 64) return null;
  const task = new Promise((resolve, reject) => {
    arrDiscoveryMetadataQueue.push({
      resolve,
      reject,
      run: async () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0 || (arrDiscoveryBackoff.get(type) || 0) > Date.now()) return null;
        let value = null,
          ttl = 60000;
        try {
          const response = await api(
            service,
            `${service.search}?term=${type === 'movie' ? 'tmdb' : 'tvdb'}:${encodeURIComponent(id)}`,
            'GET',
            undefined,
            remaining,
            AbortSignal.timeout(remaining),
          );
          if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data))
            throw new Error();
          const matches = response.data.filter(
            (raw) =>
              String(type === 'movie' ? raw.tmdbId : raw.tvdbId) === String(id) &&
              (!raw.tmdbId || String(raw.tmdbId) === String(candidate.tmdbId)),
          );
          if (matches.length === 1) {
            const raw = matches[0],
              rating = raw.ratings?.tmdb?.value ?? raw.ratings?.value ?? raw.ratings?.imdb?.value;
            value = {
              tmdbId: Number(candidate.tmdbId),
              tvdbId: type === 'series' ? Number(id) : null,
              title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 240) : '',
              year: Number.isInteger(raw.year) && raw.year >= 1800 ? raw.year : null,
              overview: typeof raw.overview === 'string' ? raw.overview.trim().slice(0, 4000) : '',
              rating:
                rating != null &&
                Number.isFinite(Number(rating)) &&
                Number(rating) >= 0 &&
                Number(rating) <= 10
                  ? Number(rating)
                  : null,
              poster: arrDiscoveryImage(raw, 'poster'),
              backdrop: arrDiscoveryImage(raw, 'fanart'),
              genreNames: Array.isArray(raw.genres)
                ? raw.genres
                    .filter((genre) => typeof genre === 'string')
                    .slice(0, 30)
                    .map((genre) => genre.slice(0, 80))
                : [],
              source: type === 'movie' ? 'radarr' : 'sonarr',
            };
            ttl = 24 * 60 * 60 * 1000;
          }
        } catch {
          arrDiscoveryBackoff.set(type, Date.now() + 30000);
        }
        const entry = { value, expires: Date.now() + ttl, bytes: Buffer.byteLength(JSON.stringify(value)) };
        if (arrDiscoveryMetadataCache.has(key)) {
          arrDiscoveryMetadataBytes -= arrDiscoveryMetadataCache.get(key).bytes;
          arrDiscoveryMetadataCache.delete(key);
        }
        while (
          arrDiscoveryMetadataCache.size &&
          (arrDiscoveryMetadataCache.size >= 256 || arrDiscoveryMetadataBytes + entry.bytes > 2 * 1024 * 1024)
        ) {
          const oldest = arrDiscoveryMetadataCache.keys().next().value;
          arrDiscoveryMetadataBytes -= arrDiscoveryMetadataCache.get(oldest).bytes;
          arrDiscoveryMetadataCache.delete(oldest);
        }
        arrDiscoveryMetadataCache.set(key, entry);
        arrDiscoveryMetadataBytes += entry.bytes;
        return value;
      },
    });
    pumpArrDiscoveryMetadata();
  });
  arrDiscoveryMetadataPending.set(key, task);
  try {
    return await task;
  } finally {
    arrDiscoveryMetadataPending.delete(key);
  }
}
async function hydrateTraktCandidates(candidates, settings) {
  const selected = candidates.slice(0, 30),
    deadline = Date.now() + 2000;
  const preferred = Promise.all(
    selected.map((candidate) => arrDiscoveryMetadata(candidate, settings.type, deadline)),
  );
  const [metadata, hydrated] = await Promise.all([
    preferred,
    tmdbDiscovery.hydrate(
      selected.map((item) => item.tmdbId),
      settings,
    ),
  ]);
  const byId = new Map(metadata.filter(Boolean).map((item) => [item.tmdbId, item]));
  return {
    ...hydrated,
    items: hydrated.items.map((item) => {
      const preferred = byId.get(Number(item.tmdbId));
      if (!preferred || (item.kind === 'series' && Number(item.tvdbId) !== preferred.tvdbId)) return item;
      const merged = { ...item, metadataSource: preferred.source };
      for (const key of ['title', 'overview', 'poster', 'backdrop'])
        if (preferred[key]) merged[key] = preferred[key];
      for (const key of ['year', 'rating']) if (preferred[key] != null) merged[key] = preferred[key];
      if (preferred.genreNames.length) merged.genreNames = preferred.genreNames;
      return merged;
    }),
  };
}
async function categorySourcePage(user, settings, category, page, isOwned, refresh) {
  const type = settings.type;
  if (category.startsWith('trakt')) {
    if (!traktDiscovery.configured() || !tmdbDiscovery.configured())
      return {
        items: [],
        hasMore: false,
        status: 'unavailable',
        errors: { [category]: 'Trakt and TMDB must both be configured for this category.' },
      };
    let result;
    if (traktDiscovery.category) result = await traktDiscovery.category({ type, category, page, refresh });
    else {
      const catalog = await traktDiscovery.catalog({ type, limit: 20, page, refresh });
      result = {
        ...catalog,
        items: catalog.rails?.[category] || [],
        ...(catalog.pagination?.[category] || { hasMore: false, nextPage: null }),
      };
    }
    if (result.status === 'unavailable') return result;
    const candidates = result.items.filter((item) => !isOwned({ ...item, kind: type }));
    const hydrated = await hydrateTraktCandidates(candidates, { ...settings, type, refresh });
    return {
      ...result,
      items: hydrated.items,
      attribution: {
        ...(result.attribution || {}),
        ...(hydrated.attribution || {}),
        tmdb: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
        tmdbUrl: 'https://www.themoviedb.org',
        trakt: 'Provisionarr uses Trakt but is not endorsed or certified by Trakt.',
        traktUrl: 'https://trakt.tv',
      },
      errors: {
        ...(result.errors || {}),
        ...(hydrated.failedCount
          ? { [category]: 'Some titles could not be validated. Continue to retry this source page.' }
          : {}),
      },
      ...(hydrated.failedCount ? { hasMore: true, nextPage: page, status: 'partial' } : {}),
    };
  }
  if (['trending', 'popular', 'topRated', 'newReleases'].includes(category) && tmdbDiscovery.configured()) {
    if (tmdbDiscovery.category) return tmdbDiscovery.category({ ...settings, category, page, refresh });
    const catalog = await tmdbDiscovery.catalog({
      ...settings,
      page,
      limit: 20,
      resolveExternalIds: false,
      refresh,
    });
    return { ...catalog, items: catalog.rails?.[category] || [], hasMore: false, nextPage: null };
  }
  if (category === 'inspired') {
    const result = await embyInspiredRecommendations(80, String(user?.preferences?.embyUserId || ''));
    const candidates = result.items.filter((item) => mediaType(item) === type && !isOwned(item));
    const slice = candidates.slice((page - 1) * 20, page * 20),
      hasMore = page * 20 < candidates.length;
    if (settings.provider || settings.genre) {
      if (!tmdbDiscovery.configured())
        return {
          items: [],
          hasMore: false,
          status: 'unavailable',
          errors: { inspired: 'These filters require the discovery catalog.' },
        };
      const hydrated = await tmdbDiscovery.hydrate(
        slice.map((item) => item.tmdbId),
        { ...settings, type, refresh },
      );
      return {
        items: hydrated.items,
        hasMore: hasMore || Boolean(hydrated.failedCount),
        nextPage: hydrated.failedCount ? page : hasMore ? page + 1 : null,
        status: hydrated.failedCount ? 'partial' : 'ready',
        errors: hydrated.failedCount
          ? { inspired: 'Some recommendations could not be validated. Continue to retry.' }
          : {},
        source: 'emby',
        attribution: hydrated.attribution || {},
        fetchedAt: hydrated.fetchedAt || null,
      };
    }
    return {
      items: slice.filter((item) => settings.includeUpcoming || releaseState(item) !== 'upcoming'),
      hasMore,
      nextPage: hasMore ? page + 1 : null,
      source: 'emby',
      status: 'ready',
      errors: {},
    };
  }
  if (tmdbDiscovery.configured())
    return {
      items: [],
      hasMore: false,
      status: 'unavailable',
      errors: { [category]: 'This generic category is not provided by the configured discovery source.' },
    };
  if (settings.provider || settings.genre)
    return {
      items: [],
      hasMore: false,
      status: 'unavailable',
      errors: { [category]: 'These filters require the discovery catalog.' },
    };
  const source =
    type === 'movie' ? await movieDiscoverySource(settings) : await tvmazeDiscoverySource(settings);
  if (!source || category === 'topRated' || (category === 'catalog' && !source.generic))
    return {
      items: [],
      hasMore: false,
      status: 'unavailable',
      errors: { [category]: 'This category is not available from the configured discovery source.' },
    };
  let rows = source.rows;
  if (category === 'trending') rows = rows.filter((row) => row.raw.isTrending);
  if (category === 'popular') rows = rows.filter((row) => row.raw.isPopular);
  rows = [...rows].sort((a, b) =>
    category === 'newReleases'
      ? Number(b.item.year || 0) - Number(a.item.year || 0)
      : Number(b.raw.popularity || b.score || 0) - Number(a.raw.popularity || a.score || 0),
  );
  return {
    items: rows.slice((page - 1) * 20, page * 20).map((row) => row.item),
    hasMore: page * 20 < rows.length,
    nextPage: page * 20 < rows.length ? page + 1 : null,
    status: 'ready',
    source: 'legacy',
    attribution: source.attribution,
  };
}
async function categoryPage(
  user,
  settings,
  category,
  page = 1,
  isOwned = null,
  refresh = false,
  retry = false,
) {
  const base = {
    category,
    title: DISCOVERY_CATEGORIES[category],
    type: settings.type,
    page,
    items: [],
    source: category.startsWith('trakt')
      ? 'trakt'
      : category === 'inspired'
        ? 'emby'
        : tmdbDiscovery.configured()
          ? 'tmdb'
          : 'legacy',
    fetchedAt: null,
    attribution: {},
    errors: {},
    status: 'empty',
    message: '',
    nextPage: null,
    hasMore: false,
  };
  isOwned = isOwned || (await categoryOwnership(settings, refresh));
  if (!isOwned)
    return {
      ...base,
      status: 'unavailable',
      message: 'Discover is unavailable while your Emby or ARR library cannot be checked.',
      hasMore: true,
      nextPage: page,
    };
  const key = JSON.stringify([
    user?.id || 'anonymous',
    user?.preferences?.embyUserId || '',
    settings.type,
    category,
    settings.region,
    settings.provider,
    settings.genre,
    settings.includeUpcoming,
  ]);
  trimCategorySnapshots();
  let state = categorySnapshots.get(key);
  if (refresh && page === 1 && !state?.pending) {
    categorySnapshots.delete(key);
    state = null;
  }
  if (!state) {
    state = {
      expires: Date.now() + 15 * 60 * 1000,
      pages: new Map(),
      lastPage: 0,
      buffer: [],
      seen: new Set(),
      sourcePage: 1,
      exhausted: false,
      attribution: {},
      times: [],
      bytes: 0,
    };
    categorySnapshots.set(key, state);
  }
  categorySnapshots.delete(key);
  categorySnapshots.set(key, state);
  while (state.pending) await state.pending;
  if (page === 1 && state.lastPage > 0 && !state.pages.has(1))
    return categoryPage(user, settings, category, page, isOwned, true, retry);
  if (
    retry &&
    page === state.lastPage &&
    ['partial', 'unavailable'].includes(state.pages.get(page)?.status)
  ) {
    state.buffer.unshift(...state.pages.get(page).items);
    state.pages.delete(page);
    state.lastPage--;
  }
  if (!state.pages.has(page) && page !== state.lastPage + 1)
    return {
      ...base,
      status: 'partial',
      message: 'This category page is no longer cached. Start at page 1 to refresh its ranking.',
      hasMore: true,
      nextPage: 1,
    };
  if (!state.pages.has(page)) {
    state.pending = (async () => {
      const errors = {},
        deadline = Date.now() + 15000;
      let scans = 0,
        unavailable = false;
      while (
        state.buffer.length < 24 &&
        !state.exhausted &&
        !state.accessLimited &&
        scans < 3 &&
        Date.now() < deadline
      ) {
        scans++;
        let result;
        try {
          result = await categorySourcePage(
            user,
            settings,
            category,
            state.sourcePage,
            isOwned,
            refresh && state.sourcePage === 1,
          );
        } catch {
          errors[category] = 'This category is temporarily unavailable. Continue to retry.';
          unavailable = true;
          break;
        }
        Object.assign(errors, result.errors || {});
        if (result.attribution && typeof result.attribution === 'object')
          Object.assign(state.attribution, result.attribution);
        if (result.fetchedAt) state.times.push(result.fetchedAt);
        if (result.status === 'unavailable') {
          unavailable = true;
          if (result.hasMore === false) state.exhausted = true;
          break;
        }
        const candidates = (result.items || []).filter(
          (item) => item.identity && !isOwned(item) && !state.seen.has(item.identity),
        );
        const resolved = [];
        for (let offset = 0; offset < candidates.length; offset += 4) {
          const batch = await Promise.all(
            candidates.slice(offset, offset + 4).map((item) =>
              settings.type === 'series' && !item.externalIdsResolved && tmdbDiscovery.configured()
                ? tmdbDiscovery.resolve(item).catch(() => ({
                    ...item,
                    requestable: false,
                    requestUnavailableReason: 'This show could not be matched right now.',
                  }))
                : item,
            ),
          );
          resolved.push(...batch);
        }
        for (const item of resolved) {
          if (isOwned(item) || state.seen.has(item.identity)) continue;
          state.seen.add(item.identity);
          state.buffer.push(item);
        }
        state.exhausted = result.hasMore === false;
        if (!state.exhausted) {
          if (!result.nextPage) {
            state.accessLimited = true;
            errors[category] =
              'The provider browsing limit was reached. Refresh this category later for a new ranking.';
            break;
          }
          if (result.nextPage <= state.sourcePage) break;
          state.sourcePage = result.nextPage;
        }
      }
      const items = state.buffer.splice(0, 24),
        hasMore = state.buffer.length > 0 || !state.exhausted,
        partial = Object.keys(errors).length > 0 || (items.length < 24 && hasMore);
      const message = state.accessLimited
        ? 'The provider browsing limit was reached; additional upstream titles cannot be paged through this API.'
        : unavailable && !items.length
          ? 'This category is temporarily unavailable. Retry this page.'
          : partial
            ? 'More candidates remain. Continue browsing to check the next group.'
            : !items.length
              ? 'No unseen titles match this category and its filters.'
              : '';
      const value = {
        items,
        errors,
        hasMore,
        nextPage:
          state.accessLimited && !state.buffer.length
            ? null
            : hasMore
              ? unavailable && !items.length
                ? page
                : page + 1
              : null,
        status:
          unavailable && !items.length
            ? 'unavailable'
            : partial
              ? 'partial'
              : items.length
                ? 'ready'
                : 'empty',
        message,
      };
      if (unavailable && !items.length && !state.exhausted) state.transient = value;
      else {
        state.transient = null;
        state.pages.set(page, value);
        state.lastPage = page;
      }
      while (state.pages.size > 4) state.pages.delete(state.pages.keys().next().value);
      state.times = state.times
        .filter((value) => Number.isFinite(Date.parse(value)))
        .sort()
        .slice(0, 1);
      state.bytes =
        Buffer.byteLength(JSON.stringify([...state.pages])) +
        Buffer.byteLength(JSON.stringify(state.buffer)) +
        state.seen.size * 64;
    })().finally(() => {
      state.pending = null;
      trimCategorySnapshots();
    });
    await state.pending;
  }
  const stored = state.pages.get(page) || state.transient;
  return {
    ...base,
    ...stored,
    items: stored.items.filter((item) => !isOwned(item)).map(mediaCard),
    attribution: { ...state.attribution },
    fetchedAt: state.times[0] || null,
  };
}
async function discoverCategory(user, query = {}) {
  const category = String(query.category || ''),
    page = Number(query.page || 1);
  if (
    !Object.hasOwn(DISCOVERY_CATEGORIES, category) ||
    !['movie', 'series'].includes(query.type) ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 10000
  )
    throw titleError('Choose a valid discovery category and page.', 400);
  if (
    (query.region && !/^[A-Z]{2}$/.test(query.region)) ||
    (query.provider && !/^[1-9]\d{0,6}$/.test(query.provider)) ||
    (query.genre && !/^[1-9]\d{0,6}$/.test(query.genre)) ||
    (query.upcoming && !['0', '1'].includes(query.upcoming))
  )
    throw titleError('Choose valid discovery filters.', 400);
  return categoryPage(user, catalogOptions(query), category, page, null, false, query.retry === '1');
}
async function collectTmdbDiscover(user, settings, refresh = false) {
  const limit = Math.max(4, Math.min(24, Number(runtimeSettings.discoveryLimit) || 12));
  const types = settings.type ? [settings.type] : ['movie', 'series'];
  const shared = await embyLibrary('', refresh).catch(() => null);
  const empty = () => ({
    ...unavailableDiscoveryCatalog(
      'Discover is unavailable while your Emby library cannot be checked. Try again when Emby is available.',
    ),
    source: 'tmdb',
  });
  if (!shared) return { source: 'tmdb', libraryChecked: false, movies: empty(), tv: empty() };
  const upstream = await Promise.allSettled(
    types.map((type) =>
      api(
        type === 'movie' ? services.radarr : services.sonarr,
        type === 'movie' ? services.radarr.library : services.sonarr.library,
      ),
    ),
  );
  const inventoryAvailable = (result) =>
    result.status === 'fulfilled' &&
    result.value.status >= 200 &&
    result.value.status < 300 &&
    Array.isArray(result.value.data);
  const upstreamOwned = upstream.flatMap((result, index) =>
    inventoryAvailable(result)
      ? result.value.data.map((item) =>
          mapMedia(item, types[index] === 'movie' ? services.radarr : services.sonarr),
        )
      : [],
  );
  const isOwned = createOwnedMatcher([...shared.items, ...upstreamOwned]);
  const result = {
    source: 'tmdb',
    type: settings.type,
    region: settings.region,
    provider: settings.provider,
    genre: settings.genre,
    libraryChecked: shared.connected,
    personalized: Boolean(user?.preferences?.embyUserId),
    movies: unavailableDiscoveryCatalog('Select Movies to browse.'),
    tv: unavailableDiscoveryCatalog('Select TV shows to browse.'),
  };
  const personal = await embyInspiredRecommendations(
    limit,
    String(user?.preferences?.embyUserId || ''),
  ).catch(() => ({ items: [] }));
  await Promise.all(
    types.map(async (type) => {
      if (!inventoryAvailable(upstream[types.indexOf(type)])) {
        result[type === 'movie' ? 'movies' : 'tv'] = {
          ...unavailableDiscoveryCatalog(
            'Discover is unavailable while your ARR library cannot be checked. Try again when the connected service is available.',
          ),
          source: 'tmdb',
        };
        return;
      }
      let catalog;
      try {
        catalog = await tmdbDiscovery.catalog({
          ...settings,
          type,
          limit: 60,
          resolveExternalIds: false,
          refresh,
        });
      } catch {
        catalog = {
          ...unavailableDiscoveryCatalog(
            'The discovery catalog is temporarily unavailable. Try again shortly.',
          ),
          source: 'tmdb',
        };
      }
      const errors = { ...(catalog.errors || {}) },
        traktRails = {},
        traktTimes = [];
      if (traktDiscovery.configured()) {
        try {
          await Promise.all(
            ['traktTrending', 'traktWatched'].map(async (name) => {
              const category = await categoryPage(user, { ...settings, type }, name, 1, isOwned, refresh);
              Object.assign(errors, category.errors || {});
              traktRails[name] = category.items;
              if (category.fetchedAt) traktTimes.push(category.fetchedAt);
            }),
          );
        } catch {
          errors.trakt =
            'Trakt discovery is temporarily unavailable. Other discovery results are still shown.';
        }
      }
      const rails = {};
      for (const name of [
        'traktTrending',
        'traktWatched',
        'trending',
        'newReleases',
        'popular',
        'topRated',
      ]) {
        rails[name] = [];
        const seen = new Set();
        if (traktRails[name]) {
          rails[name] = traktRails[name].slice(0, limit);
          continue;
        }
        const candidates = traktRails[name] || catalog.rails?.[name] || [];
        for (let offset = 0; offset < candidates.length && rails[name].length < limit; offset += 4) {
          const batch = candidates
            .slice(offset, offset + 4)
            .filter((item) => !isOwned(item) && !seen.has(item.identity));
          const resolved = await Promise.all(
            batch.map((item) =>
              type === 'series' && !item.externalIdsResolved
                ? tmdbDiscovery.resolve(item).catch(() => ({
                    ...item,
                    requestable: false,
                    requestUnavailableReason: 'This show could not be matched to Sonarr right now.',
                  }))
                : item,
            ),
          );
          for (const item of resolved) {
            if (isOwned(item) || seen.has(item.identity) || rails[name].length >= limit) continue;
            seen.add(item.identity);
            rails[name].push(mediaCard(item));
          }
        }
      }
      rails.inspired =
        settings.provider || settings.genre
          ? []
          : discoveryCards(
              personal.items.filter((item) => mediaType(item) === type && !isOwned(item)),
              new Set(),
              limit,
              'Inspired by your library',
            );
      const count = Object.values(rails).reduce((sum, items) => sum + items.length, 0);
      const hasTrakt = Boolean(rails.traktTrending.length || rails.traktWatched.length),
        partial = Object.keys(errors).length > 0;
      const fetchedTimes = [catalog.fetchedAt, ...(hasTrakt ? traktTimes : [])].filter(
        (value) => value && Number.isFinite(Date.parse(value)),
      );
      result[type === 'movie' ? 'movies' : 'tv'] = {
        ...catalog,
        rails,
        errors,
        sources: hasTrakt ? ['tmdb', 'trakt'] : ['tmdb'],
        attribution: {
          ...(catalog.attribution || {}),
          ...(hasTrakt
            ? {
                trakt: 'Provisionarr uses Trakt but is not endorsed or certified by Trakt.',
                traktUrl: 'https://trakt.tv',
              }
            : {}),
        },
        fetchedAt: fetchedTimes.length
          ? new Date(Math.min(...fetchedTimes.map(Date.parse))).toISOString()
          : null,
        status: count
          ? partial
            ? 'partial'
            : 'ready'
          : catalog.status === 'unavailable'
            ? 'unavailable'
            : partial
              ? 'partial'
              : 'empty',
        message: count
          ? ''
          : catalog.message || 'No unseen titles match these filters. Try another provider or genre.',
      };
    }),
  );
  return result;
}
async function discoveryOptions(query = {}) {
  const settings = catalogOptions(query),
    type = settings.type || 'movie';
  if (!tmdbDiscovery.configured())
    return {
      configured: false,
      source: 'legacy',
      defaultRegion: 'US',
      regions: [],
      providers: [],
      genres: [],
    };
  const [regions, providers, genres] = await Promise.all([
    tmdbDiscovery.regions(),
    tmdbDiscovery.providers({ type, region: settings.region }),
    tmdbDiscovery.genres({ type }),
  ]);
  return {
    configured: true,
    source: 'tmdb',
    defaultRegion: 'US',
    regions: regions.items.map((item) => ({
      id: item.iso_3166_1 || item.code || item.id,
      name: item.english_name || item.native_name || item.name,
    })),
    providers: providers.items.map((item) => ({
      id: item.provider_id || item.id,
      name: item.provider_name || item.name,
    })),
    genres: genres.items,
  };
}
async function discover(user = null, options = {}, refresh = false) {
  const settings = catalogOptions(options),
    key = `discover:${user?.id || 'anonymous'}:${user?.preferences?.embyUserId || 'library'}:${settings.type || 'all'}:${settings.includeUpcoming ? 'upcoming' : 'released'}:${settings.region}:${settings.provider || 'all'}:${settings.genre || 'all'}:${settings.page}`;
  if (refresh) responseCache.delete(key);
  return cachedAsync(key, 60000, () =>
    tmdbDiscovery.configured()
      ? collectTmdbDiscover(user, settings, refresh)
      : collectDiscover(user, settings),
  );
}
async function search(term, options = {}) {
  const parsed = typeof term === 'string' ? parseMediaQuery(term) : term;
  const settings = catalogOptions(options),
    selectedType = settings.type || parsed.mediaType;
  const targets = selectedType
    ? Object.values(services).filter((s) => s.type === selectedType)
    : [services.sonarr, services.radarr];
  const query = parsed.canonicalTitle || parsed.title || parsed.original;
  if (!query) return [];
  const rows = await Promise.all(
    targets.map(async (s) => {
      try {
        const [results, library] = await Promise.all([
          api(s, `${s.search}?term=${encodeURIComponent(query)}`),
          api(s, s.library),
        ]);
        if (results.status < 200 || results.status >= 300 || library.status < 200 || library.status >= 300)
          return [];
        const existing = new Map(
          (Array.isArray(library.data) ? library.data : [])
            .map((item) => [mediaIdentity(item, s), item])
            .filter(([identity]) => identity),
        );
        const candidates = [...(Array.isArray(results.data) ? results.data : []), ...existing.values()];
        return releasedFirst(
          candidates.map((item) => {
            const stored = existing.get(mediaIdentity(item, s));
            const mapped = mapMedia(stored ? { ...item, ...stored } : item, s);
            if (stored)
              mapped.availabilityLabel = `In ${s.id === 'sonarr' ? 'Sonarr' : 'Radarr'}${stored.monitored === false ? ' · unmonitored' : ''}`;
            return mapped;
          }),
          settings.includeUpcoming,
        ).filter((item) => item.identity);
      } catch {
        return [];
      }
    }),
  );
  return rankMediaResults(rows.flat(), parsed)
    .slice(0, 100)
    .map((x) => seasonDetails(x, parsed.seasonNumber));
}

const ADMIN_CATALOG_TYPES = Object.freeze({ movie: services.radarr, series: services.sonarr });
const ADMIN_CATALOG_VIEWS = new Set(['missing', 'cutoff', 'calendar']);
const RADARR_MINIMUM_AVAILABILITY = new Set(['announced', 'inCinemas', 'released', 'preDB']);
function fixtureAdminGate() {
  if (!FIXTURE_ADMIN_CONTROLS)
    throw Object.assign(new Error('Fixture-only catalog administration is disabled on this instance.'), {
      statusCode: 409,
      code: 'FIXTURE_ADMIN_ONLY',
    });
  for (const service of [services.sonarr, services.radarr]) {
    let target;
    try {
      target = new url.URL(service.url);
    } catch {
      throw Object.assign(
        new Error('Fixture-only catalog administration requires valid loopback services.'),
        { statusCode: 409, code: 'FIXTURE_ADMIN_LOOPBACK_ONLY' },
      );
    }
    if (!isLoopbackHost(target.hostname))
      throw Object.assign(
        new Error('Fixture-only catalog administration requires loopback Sonarr and Radarr targets.'),
        { statusCode: 409, code: 'FIXTURE_ADMIN_LOOPBACK_ONLY' },
      );
  }
}
function fixtureMonitorGate() {
  if (!FIXTURE_ADMIN_CONTROLS || !TEST_FIXTURE_MONITOR_TRANSPORT)
    throw Object.assign(new Error('Fixture-only monitor execution is disabled on this instance.'), {
      statusCode: 409,
      code: 'FIXTURE_ADMIN_ONLY',
    });
  if (!fixtureMonitorStore.size)
    throw Object.assign(new Error('The in-memory fixture monitor transport is unavailable.'), {
      statusCode: 409,
      code: 'FIXTURE_MONITOR_TRANSPORT_UNAVAILABLE',
    });
}
function fixtureMonitorRead(type, id) {
  const key = `${type}:${id}`,
    item = fixtureMonitorStore.get(key);
  if (!item)
    throw Object.assign(new Error('The fixture catalog item could not be read back.'), {
      statusCode: 404,
      code: 'CATALOG_ITEM_UNAVAILABLE',
    });
  const reads = (fixtureMonitorReads.get(key) || 0) + 1;
  fixtureMonitorReads.set(key, reads);
  if (TEST_FIXTURE_MONITOR_MODE === 'stale-on-confirm' && reads === 2) item.title = `${item.title} changed`;
  return JSON.parse(JSON.stringify(item));
}
function fixtureMonitorWrite(type, id, monitored) {
  const key = `${type}:${id}`,
    item = fixtureMonitorStore.get(key);
  if (!item)
    throw Object.assign(new Error('The fixture catalog item could not be read back.'), {
      statusCode: 404,
      code: 'CATALOG_ITEM_UNAVAILABLE',
    });
  if (TEST_FIXTURE_MONITOR_MODE === 'put-fail')
    throw Object.assign(new Error('The fixture monitoring update failed.'), {
      code: 'FIXTURE_MONITOR_WRITE_FAILED',
    });
  item.monitored = monitored;
  if (TEST_FIXTURE_MONITOR_MODE === 'readback-mismatch') item.monitored = !monitored;
  return JSON.parse(JSON.stringify(item));
}
function adminCatalogService(type) {
  const service = ADMIN_CATALOG_TYPES[String(type || '')];
  if (!service)
    throw Object.assign(new Error('Choose Movies or TV.'), { statusCode: 400, code: 'CATALOG_TYPE_INVALID' });
  return service;
}
function adminItemId(value) {
  const id = String(value || '');
  if (!/^[1-9]\d*$/.test(id))
    throw Object.assign(new Error('The catalog item identifier is invalid.'), {
      statusCode: 400,
      code: 'CATALOG_ITEM_INVALID',
    });
  return id;
}
function safeAdminItem(item, service) {
  return {
    id: Number(item?.id) || null,
    title: orchestrationString(titleFrom(item), 'Untitled', 160),
    type: service.type,
    monitored: item?.monitored === true,
    qualityProfileId: orchestrationNumber(item?.qualityProfileId),
    rootFolderPath: orchestrationString(item?.rootFolderPath, '', 1024) || null,
    tags: Array.isArray(item?.tags) ? item.tags.filter(Number.isInteger) : [],
    minimumAvailability:
      service.id === 'radarr' ? orchestrationString(item?.minimumAvailability, '', 40) || null : null,
    seasons:
      service.type === 'series'
        ? Array.isArray(item?.seasons)
          ? item.seasons
              .map((season) => ({
                seasonNumber: orchestrationNumber(season?.seasonNumber),
                monitored: season?.monitored === true,
              }))
              .filter((season) => season.seasonNumber !== null)
          : []
        : undefined,
  };
}
function safeAdminRows(data, service, view) {
  const rows = Array.isArray(data) ? data : data?.records || [];
  return rows.slice(0, 200).map((item) => ({
    id:
      orchestrationNumber(item?.id) ||
      orchestrationNumber(item?.seriesId) ||
      orchestrationNumber(item?.movieId),
    title: orchestrationString(item?.title || item?.series?.title || item?.movie?.title, 'Untitled', 160),
    type: service.type,
    monitored: item?.monitored === true,
    airDateUtc:
      orchestrationString(
        item?.airDateUtc || item?.physicalRelease || item?.digitalRelease || item?.inCinemas || '',
        40,
      ) || null,
    view,
  }));
}
function catalogViewPath(service, view) {
  if (view === 'calendar') {
    const start = new Date(),
      end = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    return `/api/v3/calendar?start=${start.toISOString().slice(0, 10)}&end=${end.toISOString().slice(0, 10)}`;
  }
  return `/api/v3/wanted/${view}?page=1&pageSize=200`;
}
async function adminCatalogSnapshot(type, view) {
  fixtureAdminGate();
  const service = adminCatalogService(type);
  if (!ADMIN_CATALOG_VIEWS.has(view))
    throw Object.assign(new Error('Choose missing, cutoff, or calendar.'), {
      statusCode: 400,
      code: 'CATALOG_VIEW_INVALID',
    });
  const [rows, profiles, roots, tags] = await Promise.all([
    api(service, catalogViewPath(service, view)),
    api(service, '/api/v3/qualityprofile'),
    api(service, '/api/v3/rootfolder'),
    api(service, '/api/v3/tag'),
  ]);
  if (rows.status < 200 || rows.status >= 300)
    throw Object.assign(new Error(`${service.label} ${view} view is unavailable.`), {
      statusCode: 502,
      code: 'CATALOG_VIEW_UNAVAILABLE',
    });
  return {
    type: service.type,
    view,
    items: safeAdminRows(rows.data, service, view),
    choices: {
      qualityProfiles:
        profiles.status >= 200 && profiles.status < 300
          ? (profiles.data || [])
              .map((profile) => ({
                id: orchestrationNumber(profile?.id),
                name: orchestrationString(profile?.name, 'Unnamed profile', 120),
              }))
              .filter((profile) => profile.id !== null)
          : [],
      rootFolders:
        roots.status >= 200 && roots.status < 300
          ? (roots.data || [])
              .map((root) => ({
                id: orchestrationNumber(root?.id),
                path: orchestrationString(root?.path, '', 1024),
                accessible: root?.accessible !== false,
              }))
              .filter((root) => root.id !== null && root.path)
          : [],
      tags:
        tags.status >= 200 && tags.status < 300
          ? (tags.data || [])
              .map((tag) => ({
                id: orchestrationNumber(tag?.id),
                label: orchestrationString(tag?.label, '', 120),
              }))
              .filter((tag) => tag.id !== null && tag.label)
          : [],
    },
  };
}

function stableCatalogValue(value) {
  if (Array.isArray(value)) return value.map(stableCatalogValue);
  if (value && typeof value === 'object')
    return Object.keys(value)
      .sort()
      .reduce((result, key) => {
        result[key] = stableCatalogValue(value[key]);
        return result;
      }, {});
  return value;
}
function catalogRevision(item) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(stableCatalogValue(item)))
    .digest('hex');
}
async function readAdminCatalogItem(service, id) {
  const response = await api(service, `/api/v3/${service.type}/${encodeURIComponent(id)}`);
  if (
    response.status < 200 ||
    response.status >= 300 ||
    !response.data ||
    String(response.data.id) !== String(id)
  )
    throw Object.assign(new Error('The catalog item could not be read back.'), {
      statusCode: 404,
      code: 'CATALOG_ITEM_UNAVAILABLE',
    });
  return JSON.parse(JSON.stringify(response.data));
}
function monitorPlanPublic(plan) {
  return {
    id: plan.id,
    type: plan.type,
    action: 'monitor',
    itemId: plan.itemId,
    before: plan.before,
    after: plan.after,
    revision: plan.revision,
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    writesEnabled: true,
    fixtureOnly: true,
  };
}
async function previewFixtureMonitor(body, session) {
  fixtureMonitorGate();
  exactKeys(body, new Set(['type', 'itemId', 'monitored']));
  if (typeof body.monitored !== 'boolean')
    throw Object.assign(new Error('Monitoring must be true or false.'), {
      statusCode: 400,
      code: 'CATALOG_PREVIEW_INVALID',
    });
  const service = adminCatalogService(body.type),
    id = adminItemId(body.itemId),
    rawBefore = fixtureMonitorRead(service.type, id),
    before = safeAdminItem(rawBefore, service),
    after = {
      ...before,
      seasons: before.seasons ? [...before.seasons] : undefined,
      tags: [...before.tags],
      monitored: body.monitored,
    },
    now = Date.now();
  const plan = {
    id: crypto.randomUUID(),
    type: service.type,
    action: 'monitor',
    fixtureMonitorExecution: true,
    itemId: id,
    before,
    after,
    revision: catalogRevision(rawBefore),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 2 * 60 * 1000).toISOString(),
    userId: session.user.id,
    expires: now + 2 * 60 * 1000,
    used: false,
  };
  setBounded(adminCatalogPlans, plan.id, plan, MAP_LIMITS.adminCatalogPlans);
  return monitorPlanPublic(plan);
}
async function confirmFixtureMonitor(body, session, req) {
  fixtureMonitorGate();
  exactKeys(body, new Set(['planId']));
  const plan = adminCatalogPlans.get(String(body.planId || ''));
  if (
    !plan ||
    plan.action !== 'monitor' ||
    plan.fixtureMonitorExecution !== true ||
    plan.expires < Date.now() ||
    plan.userId !== session.user.id ||
    plan.used
  )
    throw Object.assign(new Error('The monitor confirmation expired. Review the item again.'), {
      statusCode: 409,
      code: 'CATALOG_PLAN_EXPIRED',
    });
  plan.used = true;
  const service = adminCatalogService(plan.type);
  let current;
  try {
    current = fixtureMonitorRead(service.type, plan.itemId);
  } catch (error) {
    audit(req, 'admin_catalog_monitor_fixture_failed', {
      userId: session.user.id,
      type: plan.type,
      itemId: plan.itemId,
      outcome: 'FIXTURE_READBACK_FAILED',
    });
    throw error;
  }
  if (catalogRevision(current) !== plan.revision) {
    audit(req, 'admin_catalog_monitor_fixture_stale', {
      userId: session.user.id,
      type: plan.type,
      itemId: plan.itemId,
      outcome: 'FIXTURE_STALE',
    });
    throw Object.assign(new Error('The catalog item changed after preview. No fixture write was made.'), {
      statusCode: 409,
      code: 'CATALOG_PLAN_STALE',
    });
  }
  try {
    fixtureMonitorWrite(service.type, plan.itemId, plan.after.monitored);
  } catch (error) {
    audit(req, 'admin_catalog_monitor_fixture_failed', {
      userId: session.user.id,
      type: plan.type,
      itemId: plan.itemId,
      outcome: 'FIXTURE_PUT_FAILED',
    });
    throw Object.assign(new Error('The fixture monitoring update failed. No success was reported.'), {
      statusCode: 502,
      code: 'CATALOG_MONITOR_PUT_FAILED',
    });
  }
  const finalState = safeAdminItem(fixtureMonitorRead(service.type, plan.itemId), service);
  if (JSON.stringify(stableCatalogValue(finalState)) !== JSON.stringify(stableCatalogValue(plan.after))) {
    audit(req, 'admin_catalog_monitor_fixture_failed', {
      userId: session.user.id,
      type: plan.type,
      itemId: plan.itemId,
      outcome: 'FIXTURE_READBACK_MISMATCH',
    });
    throw Object.assign(new Error('Fixture read-back did not match the reviewed monitoring state.'), {
      statusCode: 502,
      code: 'CATALOG_MONITOR_READBACK_MISMATCH',
    });
  }
  audit(req, 'admin_catalog_monitor_fixture_executed', {
    userId: session.user.id,
    type: plan.type,
    itemId: plan.itemId,
    outcome: 'FIXTURE_EXECUTED',
  });
  return { ok: true, outcome: 'FIXTURE_EXECUTED', item: finalState };
}
async function previewAdminCatalogChange(body, session) {
  fixtureAdminGate();
  exactKeys(
    body,
    new Set([
      'type',
      'action',
      'itemId',
      'monitored',
      'seasonNumber',
      'qualityProfileId',
      'rootFolderPath',
      'tagIds',
      'minimumAvailability',
    ]),
  );
  const service = adminCatalogService(body.type),
    id = adminItemId(body.itemId),
    action = String(body.action || '');
  const itemResponse = await api(service, `/api/v3/${service.type}/${encodeURIComponent(id)}`);
  if (itemResponse.status < 200 || itemResponse.status >= 300)
    throw Object.assign(new Error('The catalog item could not be read back.'), {
      statusCode: 404,
      code: 'CATALOG_ITEM_UNAVAILABLE',
    });
  const before = safeAdminItem(itemResponse.data, service),
    after = { ...before, seasons: before.seasons ? [...before.seasons] : undefined, tags: [...before.tags] };
  if (action === 'monitor')
    throw Object.assign(new Error('Use the fixture monitor preview route for item monitoring.'), {
      statusCode: 400,
      code: 'CATALOG_MONITOR_ROUTE_REQUIRED',
    });
  else if (action === 'season') {
    if (
      service.type !== 'series' ||
      !Number.isInteger(body.seasonNumber) ||
      body.seasonNumber < 0 ||
      typeof body.monitored !== 'boolean' ||
      !before.seasons.some((season) => season.seasonNumber === body.seasonNumber)
    )
      throw Object.assign(new Error('TV season controls require a listed season and monitoring choice.'), {
        statusCode: 400,
        code: 'CATALOG_PREVIEW_INVALID',
      });
    after.seasons = seasonList(before.seasons, body.seasonNumber, true).map((season) =>
      Number(season.seasonNumber) === body.seasonNumber ? { ...season, monitored: body.monitored } : season,
    );
  } else if (action === 'qualityProfile') {
    const profiles = await api(service, '/api/v3/qualityprofile'),
      profileId = orchestrationNumber(body.qualityProfileId);
    if (
      !Number.isInteger(profileId) ||
      !Array.isArray(profiles.data) ||
      !profiles.data.some((profile) => Number(profile.id) === profileId)
    )
      throw Object.assign(new Error('Choose a listed quality profile.'), {
        statusCode: 400,
        code: 'CATALOG_PREVIEW_INVALID',
      });
    after.qualityProfileId = profileId;
  } else if (action === 'rootFolder') {
    const roots = await api(service, '/api/v3/rootfolder'),
      path = String(body.rootFolderPath || '');
    if (
      !Array.isArray(roots.data) ||
      !roots.data.some((root) => root.accessible !== false && root.path === path)
    )
      throw Object.assign(new Error('Choose an accessible listed root folder.'), {
        statusCode: 400,
        code: 'CATALOG_PREVIEW_INVALID',
      });
    after.rootFolderPath = path;
  } else if (action === 'tags') {
    const tags = await api(service, '/api/v3/tag'),
      tagIds = Array.isArray(body.tagIds) ? [...new Set(body.tagIds)] : [];
    if (
      tagIds.some((value) => !Number.isInteger(value)) ||
      !Array.isArray(tags.data) ||
      tagIds.some((value) => !tags.data.some((tag) => Number(tag.id) === value))
    )
      throw Object.assign(new Error('Choose only listed tags.'), {
        statusCode: 400,
        code: 'CATALOG_PREVIEW_INVALID',
      });
    after.tags = tagIds;
  } else if (action === 'minimumAvailability') {
    const value = String(body.minimumAvailability || '');
    if (service.type !== 'movie' || !RADARR_MINIMUM_AVAILABILITY.has(value))
      throw Object.assign(new Error('Choose a supported Radarr minimum-availability value.'), {
        statusCode: 400,
        code: 'CATALOG_PREVIEW_INVALID',
      });
    after.minimumAvailability = value;
  } else
    throw Object.assign(new Error('Choose a supported catalog action.'), {
      statusCode: 400,
      code: 'CATALOG_PREVIEW_INVALID',
    });
  const plan = {
    id: crypto.randomUUID(),
    type: service.type,
    action,
    itemId: id,
    before,
    after,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    writesEnabled: false,
  };
  setBounded(
    adminCatalogPlans,
    plan.id,
    { ...plan, userId: session.user.id, expires: Date.now() + 10 * 60 * 1000, used: false },
    MAP_LIMITS.adminCatalogPlans,
  );
  return plan;
}
function titleDetailPath(item) {
  const type = item.kind === 'movie' ? 'movie' : 'series';
  const candidates = [
    ['emby', item.embyId],
    ['tmdb', item.tmdbId],
    ['tvdb', type === 'series' ? item.tvdbId : null],
    ['arr', item.arrId],
  ];
  const identity = String(item.identity || '').split(':');
  if (identity[0] === type) candidates.push([identity[1], identity[2]]);
  const target = candidates.find(
    ([source, id]) =>
      ['emby', 'tmdb', 'tvdb', 'arr'].includes(source) &&
      (source === 'emby'
        ? /^[a-z0-9_-]{1,128}$/i.test(String(id || ''))
        : /^[1-9]\d*$/.test(String(id || ''))),
  );
  return target ? `#/title/${type}/${target[0]}/${encodeURIComponent(target[1])}` : null;
}
function titleError(message, statusCode = 502) {
  return Object.assign(new Error(message), { statusCode });
}
function sameTitleIdentity(a, b) {
  const keys = mediaIdentities(a);
  return [...mediaIdentities(b)].some((key) => keys.has(key));
}
function titleAvailability(status) {
  return {
    status,
    label:
      {
        available: 'Available in the library',
        partial: 'Some episodes available',
        missing: 'Not in the library',
        monitored: 'Already monitored',
        unknown: 'Availability unavailable',
      }[status] || 'Availability unavailable',
  };
}
function mergeTitleMetadata(base, preferred) {
  const result = { ...base, ...preferred };
  for (const key of ['tmdbId', 'tvdbId', 'imdbId', 'poster', 'backdrop', 'year', 'releaseDate', 'rating'])
    result[key] = preferred[key] ?? base[key] ?? null;
  if (!preferred.seasons?.length) result.seasons = base.seasons || [];
  return result;
}
const EMBY_DETAIL_FIELDS =
  'Overview,Genres,People,Studios,Taglines,ProviderIds,MediaSources,MediaStreams,Path,ProductionYear,PremiereDate,CommunityRating';
async function embyTitleItem(id, type) {
  const query = new URLSearchParams({
      Ids: id,
      Recursive: 'true',
      IncludeItemTypes: 'Movie,Series',
      Fields: EMBY_DETAIL_FIELDS,
      EnableUserData: 'false',
      Limit: '1',
    }),
    response = await embyApi(`/Items?${query}`);
  if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data?.Items))
    throw titleError('Emby title details are temporarily unavailable.');
  const raw = response.data.Items.find(
    (item) => String(item.Id) === id && item.Type === (type === 'movie' ? 'Movie' : 'Series'),
  );
  if (!raw) throw titleError('That title was not found in Emby.', 404);
  return raw;
}
async function embyTitleChildren(id, kind) {
  const rows = [],
    seen = new Set();
  for (let start = 0; start < 10000; start += 250) {
    const query = new URLSearchParams({
        Fields: EMBY_DETAIL_FIELDS,
        EnableUserData: 'false',
        StartIndex: String(start),
        Limit: '250',
      }),
      response = await embyApi(`/Shows/${encodeURIComponent(id)}/${kind}?${query}`);
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data?.Items))
      throw titleError('Emby season or episode details are temporarily unavailable.');
    const page = response.data.Items;
    for (const item of page) {
      if (!item.Id || seen.has(String(item.Id)))
        throw titleError('Emby returned an incomplete episode listing.');
      seen.add(String(item.Id));
      rows.push(item);
    }
    const total = response.data.TotalRecordCount;
    if (Number.isInteger(total) && total >= 0) {
      if (rows.length >= total) return rows;
      if (!page.length) throw titleError('Emby returned an incomplete episode listing.');
    } else if (page.length < 250) return rows;
  }
  throw titleError('This title has too many episodes to display completely.');
}
function embyHasFile(raw) {
  return (
    raw.IsVirtualItem !== true &&
    raw.LocationType !== 'Virtual' &&
    (raw.LocationType === 'FileSystem' || Boolean(raw.Path) || Boolean(raw.MediaSources?.length))
  );
}
function embyTitleMetadata(raw) {
  return {
    ...mapEmbyItem(raw),
    runtimeMinutes: Number(raw.RunTimeTicks) > 0 ? Math.round(Number(raw.RunTimeTicks) / 600000000) : null,
    genreNames: Array.isArray(raw.Genres) ? raw.Genres.map(String) : [],
    tagline: raw.Taglines?.[0] || '',
    contentRating: raw.OfficialRating || null,
    studioNames: (raw.Studios || []).map((studio) => studio.Name).filter(Boolean),
    cast: (raw.People || [])
      .filter((person) => person.Type === 'Actor')
      .slice(0, 24)
      .map((person) => ({
        name: person.Name || '',
        character: person.Role || '',
        profile:
          person.PrimaryImageTag && /^[a-z0-9_-]{1,128}$/i.test(String(person.Id || ''))
            ? `/api/images/emby/${encodeURIComponent(person.Id)}`
            : null,
      })),
  };
}
async function fillEmbyCastImages(item, catalogItem) {
  if (!item.cast?.some((person) => !person.profile) || !tmdbDiscovery.configured()) return item;
  const source = /^[1-9]\d*$/.test(String(item.tmdbId || ''))
    ? 'tmdb'
    : item.kind === 'series' && /^[1-9]\d*$/.test(String(item.tvdbId || ''))
      ? 'tvdb'
      : null;
  if (!source) return item;
  try {
    const id = item[`${source}Id`],
      catalog = catalogItem || (await tmdbDiscovery.details({ type: item.kind, source, id }));
    if (catalog.kind !== item.kind || String(catalog[`${source}Id`]) !== String(id)) return item;
    const key = (name) =>
        String(name || '')
          .normalize('NFC')
          .trim()
          .replace(/\s+/g, ' ')
          .toLocaleLowerCase('en-US'),
      matches = new Map();
    for (const person of catalog.cast || []) {
      const name = key(person.name);
      if (name) matches.set(name, matches.has(name) ? null : person);
    }
    let changed = false;
    const cast = item.cast.map((person) => {
      const match = matches.get(key(person.name));
      if (person.profile || !match?.profile) return person;
      changed = true;
      return { ...person, profile: match.profile };
    });
    return changed ? { ...item, cast, attribution: catalog.attribution } : item;
  } catch {
    return item;
  }
}
function titleStorage(raw, source, position = {}) {
  const sources = source === 'Emby' ? (raw.MediaSources?.length ? raw.MediaSources : [raw]) : [raw];
  return sources.flatMap((file) => {
    const diskPath = file.Path || file.path;
    if (typeof diskPath !== 'string' || !/^(?:\/(?!\/)|[a-z]:[\\/]|\\\\)/i.test(diskPath)) return [];
    const streams = file.MediaStreams || raw.MediaStreams || [],
      video = streams.find((stream) => stream.Type === 'Video') || {},
      audio = streams.find((stream) => stream.Type === 'Audio') || {},
      info = file.mediaInfo || {};
    const size = Number(file.Size ?? file.size),
      height = Number(video.Height || info.height),
      width = Number(video.Width || info.width);
    return [
      {
        source,
        path: diskPath,
        sizeBytes: Number.isFinite(size) && size >= 0 ? size : null,
        quality: file.quality?.quality?.name || video.DisplayTitle || null,
        videoCodec: video.Codec || info.videoCodec || null,
        audioCodec: audio.Codec || info.audioCodec || null,
        resolution: width && height ? `${width} × ${height}` : info.resolution || null,
        ...position,
      },
    ];
  });
}
async function titleDetails(type, source, id, user) {
  if (
    !['movie', 'series'].includes(type) ||
    !['tmdb', 'tvdb', 'emby', 'arr'].includes(source) ||
    (source === 'tvdb' && type !== 'series') ||
    !(source === 'emby' ? /^[a-z0-9_-]{1,128}$/i.test(id) : /^[1-9]\d*$/.test(id))
  )
    throw titleError('Choose a valid title link.', 400);
  const service = services[type === 'movie' ? 'radarr' : 'sonarr'],
    errors = [],
    storage = [],
    owner = user.role === 'owner';
  const report = (source, message) => {
    if (!errors.some((error) => error.source === source && error.message === message))
      errors.push({ source, message });
  };
  let item = { kind: type, serviceId: service.id, service: service.label, [`${source}Id`]: id },
    embyRaw = null,
    arrRaw = null,
    arrCollection = null,
    libraryChecked = !EMBY_URL && !EMBY_API_KEY,
    arrChecked = false;
  const [metadataRead, arrRead, libraryRead] = await Promise.allSettled([
    source === 'emby'
      ? embyTitleItem(id, type)
      : (source === 'tmdb' || source === 'tvdb') && tmdbDiscovery.configured()
        ? tmdbDiscovery.details({ type, id, source })
        : Promise.resolve(null),
    api(service, service.library),
    source !== 'emby' && EMBY_URL && EMBY_API_KEY ? embyLibrary() : Promise.resolve(null),
  ]);
  if (source === 'emby') {
    if (metadataRead.status === 'rejected') throw metadataRead.reason;
    embyRaw = metadataRead.value;
    item = embyTitleMetadata(embyRaw);
    libraryChecked = true;
  }
  if (source === 'tmdb' || source === 'tvdb') {
    if (metadataRead.status === 'fulfilled') item = { ...item, ...metadataRead.value };
    else report('tmdb', 'Catalog metadata is temporarily unavailable.');
  }
  try {
    if (arrRead.status === 'rejected') throw arrRead.reason;
    const result = arrRead.value;
    if (result.status < 200 || result.status >= 300 || !Array.isArray(result.data)) throw new Error();
    arrChecked = true;
    const matches = result.data.filter((raw) =>
      source === 'arr' ? String(raw.id) === id : sameTitleIdentity(item, mapMedia(raw, service)),
    );
    arrRaw = matches[0] || null;
    if (arrRaw) {
      const result = await api(service, `/api/v3/${type}/${encodeURIComponent(arrRaw.id)}`);
      if (result.status >= 200 && result.status < 300 && String(result.data?.id) === String(arrRaw.id))
        arrRaw = result.data;
      item = { ...mergeTitleMetadata(mapMedia(arrRaw, service), item), arrId: arrRaw.id };
    }
    if (matches.length === 1) arrCollection = arrRaw?.collection;
  } catch {
    report(service.id, `${service.label} catalog details are temporarily unavailable.`);
  }
  if (!embyRaw && EMBY_URL && EMBY_API_KEY) {
    try {
      if (libraryRead.status === 'rejected') throw libraryRead.reason;
      const library = libraryRead.value;
      libraryChecked = library.connected;
      const match = library.items.find((row) => sameTitleIdentity(item, row));
      if (match) embyRaw = await embyTitleItem(String(match.embyId), type);
    } catch {
      libraryChecked = false;
      report('emby', 'Emby availability could not be checked.');
    }
  } else if (!libraryChecked) report('emby', 'Emby availability could not be checked.');
  if (embyRaw) {
    const catalogItem = item.attribution ? item : null;
    item = { ...mergeTitleMetadata(item, embyTitleMetadata(embyRaw)), arrId: arrRaw?.id || null };
    item = await fillEmbyCastImages(item, catalogItem);
  }
  let requestItem = null;
  const lookupId = type === 'movie' ? item.tmdbId : item.tvdbId;
  if (/^[1-9]\d*$/.test(String(lookupId || '')) && libraryChecked && arrChecked) {
    if (arrRaw)
      requestItem = { ...mapMedia(arrRaw, service), ...item, seasons: arrRaw.seasons || item.seasons || [] };
    else
      try {
        const result = await api(
          service,
          `${service.search}?term=${type === 'movie' ? 'tmdb' : 'tvdb'}:${encodeURIComponent(lookupId)}`,
        );
        if (result.status < 200 || result.status >= 300 || !Array.isArray(result.data)) throw new Error();
        const matches = result.data.filter(
            (raw) => String(type === 'movie' ? raw.tmdbId : raw.tvdbId) === String(lookupId),
          ),
          raw = matches[0];
        if (raw) {
          if (matches.length === 1) arrCollection = raw.collection;
          requestItem = {
            ...mapMedia(raw, service),
            ...item,
            arrId: null,
            seasons: raw.seasons || item.seasons || [],
          };
          if (!item.title) item = { ...requestItem };
        }
      } catch {
        report(service.id, 'Request eligibility could not be verified.');
      }
  }
  if (!item.title)
    throw titleError(
      errors.length ? 'Title details are temporarily unavailable.' : 'That title was not found.',
      errors.length ? 502 : 404,
    );
  const [arrEpisodesRead, arrFilesRead, embySeasonsRead, embyEpisodesRead] =
    type === 'series'
      ? await Promise.allSettled([
          arrRaw ? api(service, `/api/v3/episode?seriesId=${encodeURIComponent(arrRaw.id)}`) : null,
          arrRaw && owner
            ? api(service, `/api/v3/episodefile?seriesId=${encodeURIComponent(arrRaw.id)}`)
            : null,
          embyRaw ? embyTitleChildren(String(embyRaw.Id), 'Seasons') : null,
          embyRaw ? embyTitleChildren(String(embyRaw.Id), 'Episodes') : null,
        ])
      : [];
  let availability = titleAvailability(
    embyRaw
      ? type === 'series'
        ? 'unknown'
        : embyHasFile(embyRaw)
          ? 'available'
          : 'unknown'
      : !libraryChecked
        ? 'unknown'
        : arrRaw?.hasFile
          ? 'available'
          : arrRaw
            ? arrRaw.monitored === false
              ? 'missing'
              : 'monitored'
            : arrChecked
              ? 'missing'
              : 'unknown',
  );
  const seasonMap = new Map(),
    episodeMap = new Map();
  function season(number, metadata = {}) {
    if (!Number.isInteger(number) || number < 0) return null;
    const previous = seasonMap.get(number) || {
      seasonNumber: number,
      name: number === 0 ? 'Specials' : `Season ${number}`,
      episodeCount: 0,
      episodes: [],
    };
    const value = { ...previous, ...metadata };
    seasonMap.set(number, value);
    return value;
  }
  for (const entry of item.seasons || [])
    season(Number(entry.seasonNumber), {
      name:
        entry.name ||
        entry.seasonTitle ||
        (Number(entry.seasonNumber) === 0 ? 'Specials' : `Season ${entry.seasonNumber}`),
      overview: entry.overview || '',
      poster: arrDiscoveryImage({ remotePoster: entry.poster }, 'poster'),
      episodeCount: Number(entry.episodeCount || entry.statistics?.totalEpisodeCount) || 0,
    });
  if (type === 'series' && arrRaw) {
    for (const entry of arrRaw.seasons || [])
      season(Number(entry.seasonNumber), {
        episodeCount:
          Number(entry.statistics?.totalEpisodeCount) ||
          seasonMap.get(Number(entry.seasonNumber))?.episodeCount ||
          0,
      });
    try {
      if (arrEpisodesRead.status === 'rejected') throw arrEpisodesRead.reason;
      const result = arrEpisodesRead.value;
      if (result.status < 200 || result.status >= 300 || !Array.isArray(result.data)) throw new Error();
      for (const raw of result.data) {
        if (!season(Number(raw.seasonNumber)) || !Number.isInteger(raw.episodeNumber)) continue;
        episodeMap.set(`${raw.seasonNumber}:${raw.episodeNumber}`, {
          episodeNumber: raw.episodeNumber,
          seasonNumber: raw.seasonNumber,
          title: raw.title || `Episode ${raw.episodeNumber}`,
          overview: raw.overview || '',
          airDate: raw.airDateUtc || raw.airDate || null,
          runtimeMinutes: Number(raw.runtime) || null,
          availability: titleAvailability(raw.hasFile ? 'available' : 'missing'),
        });
      }
    } catch {
      report(service.id, 'Episode details are temporarily unavailable.');
    }
    if (owner)
      try {
        if (arrFilesRead.status === 'rejected') throw arrFilesRead.reason;
        const result = arrFilesRead.value;
        if (result.status < 200 || result.status >= 300 || !Array.isArray(result.data)) throw new Error();
        for (const file of result.data)
          storage.push(...titleStorage(file, 'Sonarr', { seasonNumber: file.seasonNumber ?? null }));
      } catch {
        report(service.id, 'Episode file details are temporarily unavailable.');
      }
  }
  if (type === 'series' && embyRaw) {
    const results = [embySeasonsRead, embyEpisodesRead];
    if (results[0].status === 'fulfilled')
      for (const raw of results[0].value)
        season(Number(raw.IndexNumber), {
          name: raw.Name || `Season ${raw.IndexNumber}`,
          overview: raw.Overview || '',
          poster: raw.ImageTags?.Primary ? `/api/images/emby/${encodeURIComponent(raw.Id)}` : null,
          episodeCount: Number(raw.ChildCount) || seasonMap.get(Number(raw.IndexNumber))?.episodeCount || 0,
        });
    else report('emby', 'Emby season details are temporarily unavailable.');
    if (results[1].status === 'fulfilled')
      for (const raw of results[1].value) {
        const number = Number(raw.ParentIndexNumber),
          episodeNumber = Number(raw.IndexNumber);
        if (!season(number) || !Number.isInteger(episodeNumber) || episodeNumber < 0) continue;
        episodeMap.set(`${number}:${episodeNumber}`, {
          episodeNumber,
          seasonNumber: number,
          title: raw.Name || `Episode ${episodeNumber}`,
          overview: raw.Overview || '',
          airDate: raw.PremiereDate || null,
          runtimeMinutes:
            Number(raw.RunTimeTicks) > 0 ? Math.round(Number(raw.RunTimeTicks) / 600000000) : null,
          availability: titleAvailability(embyHasFile(raw) ? 'available' : 'missing'),
        });
        if (owner) storage.push(...titleStorage(raw, 'Emby', { seasonNumber: number, episodeNumber }));
      }
    else report('emby', 'Emby episode details are temporarily unavailable.');
  }
  for (const episode of episodeMap.values()) seasonMap.get(episode.seasonNumber).episodes.push(episode);
  const seasons = [...seasonMap.values()]
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .map((entry) => {
      entry.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
      entry.episodeCount = Math.max(entry.episodeCount, entry.episodes.length);
      entry.availableEpisodeCount = entry.episodes.filter(
        (episode) => episode.availability.status === 'available',
      ).length;
      const complete = entry.episodeCount > 0 && entry.availableEpisodeCount >= entry.episodeCount,
        status = complete
          ? 'available'
          : entry.availableEpisodeCount
            ? 'partial'
            : entry.episodes.length
              ? 'missing'
              : 'unknown';
      const requestable = Boolean(requestItem) && libraryChecked && !complete,
        card = mediaCard({
          ...requestItem,
          ...item,
          seasons: requestItem?.seasons || [],
          seasonNumber: entry.seasonNumber,
          seasonTitle: entry.name,
          requestable,
          requestUnavailableReason: complete
            ? 'This season is already available.'
            : 'Request eligibility could not be verified.',
        });
      return {
        ...entry,
        availability: titleAvailability(status),
        mediaRef: card.mediaRef,
        requestable: card.requestable,
        requestUnavailableReason: requestable ? '' : card.requestUnavailableReason,
      };
    });
  if (type === 'series' && seasons.length) {
    const all = seasons.every((entry) => entry.availability.status === 'available'),
      any = seasons.some((entry) => entry.availableEpisodeCount > 0);
    availability = titleAvailability(all ? 'available' : any ? 'partial' : availability.status);
  }
  if (owner && embyRaw && type === 'movie') storage.push(...titleStorage(embyRaw, 'Emby'));
  if (owner && arrRaw?.movieFile) storage.push(...titleStorage(arrRaw.movieFile, 'Radarr'));
  const requestable =
    Boolean(requestItem) && libraryChecked && !embyRaw && (!arrRaw || (type === 'movie' && !arrRaw.hasFile));
  const card = mediaCard({
    ...requestItem,
    ...item,
    requestable,
    requestUnavailableReason: !libraryChecked
      ? 'Emby availability could not be checked.'
      : embyRaw
        ? 'This title is already in the library.'
        : arrRaw
          ? 'This title is already monitored.'
          : 'Request eligibility could not be verified.',
  });
  const allSeasons =
    type === 'series'
      ? mediaCard({
          ...requestItem,
          ...item,
          allSeasons: true,
          seasonNumber: null,
          seasonTitle: 'All seasons',
          requestable:
            Boolean(requestItem) &&
            libraryChecked &&
            seasons.some((entry) => entry.seasonNumber > 0 && entry.availability.status !== 'available'),
          requestUnavailableReason: 'No requestable seasons are currently available.',
        })
      : null;
  const requests = loadRequests()
    .filter(
      (request) =>
        request.requestedBy === user.id &&
        request.service === service.label &&
        ((arrRaw && String(request.arrId) === String(arrRaw.id)) ||
          (request.requestItem && sameTitleIdentity({ ...request.requestItem, kind: type }, item))),
    )
    .map((request) => ({
      id: request.id,
      status: request.displayStatus || request.status,
      seasonNumber: request.requestedSeason ?? null,
      requestedSeason: request.requestedSeason ?? null,
      createdAt: request.createdAt,
    }));
  const collectionEvidence = Object.hasOwn(item, 'collection')
    ? item.collection
    : arrCollection
      ? { id: arrCollection.tmdbId, name: arrCollection.title || arrCollection.name }
      : null;
  const collection =
    type === 'movie' &&
    /^[1-9]\d*$/.test(String(collectionEvidence?.id || '')) &&
    Number.isSafeInteger(Number(collectionEvidence.id))
      ? {
          id: Number(collectionEvidence.id),
          name: String(collectionEvidence.name || '')
            .trim()
            .slice(0, 240),
        }
      : null;
  let collectionRef = null;
  if (collection && item.tmdbId && libraryChecked && arrChecked) {
    collectionRef = crypto.randomBytes(18).toString('base64url');
    setBounded(
      mediaRefs,
      collectionRef,
      { item: { ...requestItem, ...item, collectionOnly: true }, expires: Date.now() + 15 * 60 * 1000 },
      MAP_LIMITS.mediaRefs,
    );
  }
  const result = {
    status: errors.length ? 'partial' : 'ready',
    sources: [
      ...(embyRaw ? ['emby'] : []),
      ...(item.attribution ? ['tmdb'] : []),
      ...(arrRaw ? [service.id] : []),
    ],
    item: {
      ...card,
      tmdbId: item.tmdbId || null,
      collection,
      collectionRef,
      runtimeMinutes: item.runtimeMinutes || arrRaw?.runtime || null,
      genreNames: item.genreNames || arrRaw?.genres || [],
      tagline: item.tagline || '',
      cast: item.cast || [],
      contentRating: item.contentRating || arrRaw?.certification || null,
      studioNames: item.studioNames || [],
    },
    availability,
    seasons,
    allSeasons,
    requests,
    errors,
  };
  if (item.attribution) result.attribution = item.attribution;
  if (owner)
    result.storage = storage.filter(
      (row, index, rows) => rows.findIndex((other) => other.path === row.path) === index,
    );
  return result;
}
function mediaCard(item) {
  const requestable = item.requestable !== false,
    mediaRef = requestable ? crypto.randomBytes(18).toString('base64url') : null;
  if (requestable)
    setBounded(mediaRefs, mediaRef, { item, expires: Date.now() + 15 * 60 * 1000 }, MAP_LIMITS.mediaRefs);
  return {
    kind: 'media',
    detailPath: titleDetailPath(item),
    mediaRef,
    requestable,
    requestUnavailableReason: requestable ? '' : item.requestUnavailableReason || '',
    title: item.title,
    year: item.year,
    releaseDate: item.releaseDate || null,
    mediaType: item.kind === 'movie' ? 'movie' : 'series',
    service: item.serviceId,
    identity: item.identity || null,
    tvdbId: item.tvdbId || null,
    tvmazeId: item.tvmazeId || null,
    poster: item.poster,
    backdrop: item.backdrop || null,
    rating: item.rating ?? null,
    genres: item.genres || [],
    overview: item.overview,
    reason: item.reason || '',
    availabilityLabel: item.availabilityLabel || null,
    availability: requestable ? (item.arrId ? 'library_or_monitored' : 'can_request') : 'unavailable',
    allSeasons: item.allSeasons === true,
    seasonNumber: item.seasonNumber ?? null,
    seasonTitle: item.seasonTitle || null,
    actions: requestable ? ['view', 'propose_request'] : ['view'],
  };
}
function proposalFor(req, mediaRef, userId) {
  const ref = mediaRefs.get(mediaRef);
  if (!ref || ref.expires < Date.now()) throw new Error('That result expired. Search again.');
  const id = crypto.randomBytes(24).toString('base64url');
  const proposal = {
    id,
    type: 'media_request',
    item: ref.item,
    userId,
    expires: Date.now() + 5 * 60 * 1000,
    used: false,
  };
  setBounded(pendingActions, id, proposal, MAP_LIMITS.pendingActions);
  return {
    id,
    type: proposal.type,
    title: proposal.item.title,
    year: proposal.item.year,
    mediaType: proposal.item.kind === 'movie' ? 'movie' : 'series',
    service: proposal.item.serviceId,
    seasonNumber: proposal.item.seasonNumber ?? null,
    seasonTitle: proposal.item.seasonTitle || null,
    confirmationRequired: true,
    expiresAt: new Date(proposal.expires).toISOString(),
  };
}
async function rejectionProposal(downloadId, userId, action = 'refetch') {
  if (!['refetch', 'delete'].includes(action)) throw new Error('Unknown queue action.');
  const item = await downloadTarget(downloadId, action);
  const id = crypto.randomBytes(24).toString('base64url'),
    proposal = {
      id,
      type: action === 'delete' ? 'delete_release' : 'reject_release',
      action,
      downloadId: item.id,
      item,
      userId,
      expires: Date.now() + 5 * 60 * 1000,
      used: false,
    };
  setBounded(pendingActions, id, proposal, MAP_LIMITS.pendingActions);
  return {
    id,
    type: proposal.type,
    title: item.title,
    service: item.serviceId,
    unsafeRejected: item.unsafeRejected,
    confirmationRequired: true,
    warning: `Delete “${item.title}” from the download client and delete its downloaded files?${item.releaseCount > 1 ? ` This release spans ${item.releaseCount} queue entries.` : ''} ${action === 'refetch' ? 'Blocklist this release and search for a replacement.' : 'No replacement will be requested.'}`,
    expiresAt: new Date(proposal.expires).toISOString(),
  };
}
async function confirmProposal(req, id, user) {
  const p = pendingActions.get(id);
  if (!p || p.used || p.expires < Date.now() || p.userId !== user.id)
    throw new Error('This confirmation expired. Search again.');
  p.used = true;
  if (p.type === 'reject_release' || p.type === 'delete_release') {
    if (user.role !== 'owner') throw new Error('Owner access required.');
    if (
      !audit(req, p.action === 'delete' ? 'release_deletion_confirmed' : 'release_rejection_confirmed', {
        title: p.item.title,
        service: p.item.serviceId,
        userId: user.id,
        unsafeRejected: p.item.unsafeRejected,
      })
    )
      throw new Error('The safety audit could not be recorded, so no files were changed.');
    // An ARR queue may still show a just-removed release in another tab.
    for (const other of pendingActions.values()) {
      if (
        other.downloadId &&
        String(other.item.downloadId).toLowerCase() === String(p.item.downloadId).toLowerCase()
      )
        other.used = true;
    }
    const result = await downloadAction(p.downloadId, p.action, p.item);
    audit(
      req,
      p.action === 'delete'
        ? 'release_deleted'
        : result.ok
          ? 'release_rejected'
          : 'release_removed_search_unconfirmed',
      {
        title: p.item.title,
        service: p.item.serviceId,
        userId: user.id,
        unsafeRejected: p.item.unsafeRejected,
      },
    );
    return result;
  }
  return submitRequest(req, p.item, user, 'request_confirmed', { operationId: `proposal:${id}` });
}
function diskStatus() {
  return require('./lib/storage').diskStatus(MEDIA_ROOT, runtimeSettings);
}
const { health, operationalHealth } = require('./lib/health').createHealth({ services, api, diskStatus });
async function adminOverview() {
  const queue = downloadSnapshot();
  const [system, requests, library, downloads] = await Promise.all([
    operationalHealth(queue),
    requestHistory(),
    embyLibrary().catch(() => ({ connected: false, items: [], total: 0 })),
    queue,
  ]);
  const counts = {
    available: 0,
    downloading: 0,
    importing: 0,
    failed: 0,
    waiting: 0,
    pending_approval: 0,
    queued: 0,
  };
  for (const request of requests) {
    const key = request.displayStatus || request.status || 'waiting';
    counts[key] = (counts[key] || 0) + 1;
  }
  const activeDownloads = downloads.rows.filter((x) =>
      ['downloading', 'checking', 'importing', 'queued'].includes(x.state),
    ),
    failedDownloads = downloads.rows.filter(
      (x) => ['failed', 'warning', 'importBlocked'].includes(x.state) || x.unsafeRejected,
    );
  const total = Number(system.disk.total || 0),
    used = Number(system.disk.used || 0);
  return {
    checkedAt: new Date().toISOString(),
    status: system.alerts.length || system.disk.low ? 'attention' : 'healthy',
    plainStatus: system.alerts.length
      ? `${system.alerts.length} item${system.alerts.length === 1 ? ' needs' : 's need'} attention.`
      : 'Everything is working normally.',
    alerts: system.alerts.slice(0, 12),
    readOnly: system.readOnly,
    requestCounts: counts,
    totalRequests: requests.length,
    library: {
      connected: library.connected,
      total: library.total || library.items?.length || 0,
      server: library.server || null,
    },
    storage: {
      total,
      used,
      free: Number(system.disk.free || 0),
      usedPercent: total ? Math.round((used / total) * 100) : null,
      freeGb: system.disk.freeGb,
      freePercent: system.disk.freePercent,
      low: system.disk.low,
      path: system.disk.path || null,
    },
    services: system.services.map((x) => ({
      id: x.id,
      label: x.label,
      ok: x.ok,
      version: x.version || null,
    })),
    downloads: {
      connected: downloads.connected,
      checkedAt: downloads.checkedAt,
      total: downloads.rows.length,
      active: activeDownloads.length,
      failed: failedDownloads.length,
      rows: publicDownloads(downloads).rows.slice(0, 8),
    },
    recentAudit: auditEntries(10),
  };
}
async function diagnostics() {
  let version = 'development';
  try {
    version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || version;
  } catch {}
  const memory = process.memoryUsage();
  return {
    checkedAt: new Date().toISOString(),
    startedAt: APP_STARTED_AT,
    uptimeSeconds: Math.round(process.uptime()),
    version,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal },
    state: {
      sessions: sessions.size,
      pendingConfirmations: pendingActions.size,
      cachedMediaResults: mediaRefs.size,
      rateLimitSubjects: rateLimits.size,
    },
    paths: { dataWritable: fs.existsSync(DATA_ROOT), mediaMounted: !(await diskStatus()).error },
    configuration: { secureCookies: SECURE_COOKIES, trustProxy: TRUST_PROXY, listenHost: LISTEN_HOST },
  };
}
function loadRequests() {
  return stores.requests.read();
}
function writeRequests(items) {
  stores.requests.write(retainHistory(items));
}
function saveRequest(item) {
  const items = loadRequests();
  items.unshift({
    id: item.id || crypto.randomUUID(),
    createdAt: item.createdAt || new Date().toISOString(),
    ...item,
  });
  writeRequests(items);
}
async function requestQueueRows(service) {
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const response = await api(
      service,
      `/api/v3/queue?page=${page}&pageSize=250&includeUnknown${service.id === 'radarr' ? 'Movie' : 'Series'}Items=true`,
    );
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data?.records))
      throw Object.assign(new Error('The download queue could not be checked. Refresh before requesting.'), {
        statusCode: 502,
        code: 'REQUEST_STATE_UNKNOWN',
      });
    rows.push(...response.data.records);
    const total = response.data.totalRecords;
    if (
      (total === undefined && response.data.records.length < 250) ||
      (Number.isInteger(total) && rows.length >= total)
    )
      return rows;
    if (!response.data.records.length) break;
  }
  throw Object.assign(new Error('The complete download queue could not be checked.'), {
    statusCode: 502,
    code: 'REQUEST_STATE_UNKNOWN',
  });
}
async function movieRequestInventory() {
  const [response, queue, library] = await Promise.all([
    api(services.radarr, services.radarr.library),
    requestQueueRows(services.radarr),
    EMBY_URL && EMBY_API_KEY ? embyLibrary() : Promise.resolve({ connected: true, items: [] }),
  ]);
  if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data) || !library.connected)
    throw Object.assign(new Error('Movie availability could not be verified.'), {
      statusCode: 502,
      code: 'REQUEST_STATE_UNKNOWN',
    });
  return { movies: response.data, queue, library: library.items || [] };
}
function movieRequestState(item, inventory) {
  const id = Number(item.tmdbId);
  if (!Number.isSafeInteger(id) || id < 1)
    throw Object.assign(new Error('An exact movie identity is required.'), {
      statusCode: 409,
      code: 'REQUEST_IDENTITY_UNKNOWN',
    });
  const existing = inventory.movies.find((row) => Number(row.tmdbId) === id) || null;
  const owned = inventory.library.some((row) => row.kind === 'movie' && Number(row.tmdbId) === id);
  const completed = new Set(
    loadRequests()
      .filter((row) => row.completedAt)
      .map((row) => row.id),
  );
  const recentlyAdmitted = quotaStore
    .load()
    .admissions.some(
      (row) =>
        row.metadata?.service === 'radarr' &&
        Number(row.metadata?.tmdbId) === id &&
        (['reserved', 'dispatching', 'uncertain'].includes(row.state) ||
          (row.state === 'accepted' &&
            !completed.has(row.requestId) &&
            Date.now() - Date.parse(row.acceptedAt) < 5 * 60 * 1000)),
    );
  const status =
    existing?.hasFile || owned
      ? 'available'
      : existing && inventory.queue.some((row) => Number(row.movieId) === Number(existing.id))
        ? 'downloading'
        : recentlyAdmitted
          ? 'requested'
          : 'requestable';
  return {
    existing,
    status,
    cost: status === 'requestable' ? 1 : 0,
    identities: status === 'requestable' ? [`movie:${id}`] : [],
    episodeIds: [],
  };
}
async function collectionRequestPlan(item, refresh = false) {
  const collection = await movieCollections.resolve({ tmdbId: Number(item.tmdbId), refresh });
  if (!collection)
    throw Object.assign(new Error('No verified movie collection is available for this title.'), {
      statusCode: 409,
      code: 'COLLECTION_NOT_FOUND',
    });
  const inventory = await movieRequestInventory(),
    items = collection.movies.map((movie) => {
      const state = movieRequestState(movie, inventory),
        date = Date.parse(movie.releaseDate || '');
      const released = Number.isFinite(date) ? date <= Date.now() : state.existing?.isAvailable === true;
      const status =
        state.status !== 'requestable'
          ? state.status
          : movie.excluded
            ? 'excluded'
            : !released
              ? 'unreleased'
              : 'requestable';
      return { ...movie, status, arrId: state.existing?.id || null, kind: 'movie', serviceId: 'radarr' };
    });
  return {
    collectionName: collection.name,
    collectionId: collection.id,
    items,
    cost: items.filter((row) => row.status === 'requestable').length,
    identities: items.filter((row) => row.status === 'requestable').map((row) => `movie:${row.tmdbId}`),
  };
}
async function episodeQuotaPlan(item) {
  if (item.requestCollection === true) return collectionRequestPlan(item);
  if (item.kind !== 'series') return movieRequestState(item, await movieRequestInventory());
  const allSeasons = item.allSeasons === true,
    season = Number(item.seasonNumber);
  if (!allSeasons && (item.seasonNumber == null || !Number.isInteger(season) || season < 0))
    throw Object.assign(new Error('Choose a season or All seasons so its missing episodes can be counted.'), {
      statusCode: 409,
      code: 'QUOTA_SCOPE_UNKNOWN',
    });
  const selected = (row) => (allSeasons ? Number(row.seasonNumber) > 0 : Number(row.seasonNumber) === season);
  const existing = await findExistingSeries(item);
  if (existing) {
    const response = await api(
      services.sonarr,
      `/api/v3/episode?seriesId=${encodeURIComponent(existing.id)}`,
    );
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data))
      throw Object.assign(new Error('Sonarr episode details are unavailable. Refresh and try again.'), {
        statusCode: 502,
        code: 'QUOTA_SCOPE_UNKNOWN',
      });
    const scope = response.data.filter(selected);
    if (!scope.length || scope.some((row) => !Number.isInteger(Number(row.id)) || Number(row.id) < 1))
      throw Object.assign(new Error('Sonarr returned incomplete episode identities.'), {
        statusCode: 502,
        code: 'QUOTA_SCOPE_UNKNOWN',
      });
    const queue = await requestQueueRows(services.sonarr),
      queued = (row) =>
        queue.some(
          (entry) =>
            Number(entry.seriesId) === Number(existing.id) &&
            (!entry.episodeId || Number(entry.episodeId) === Number(row.id)),
        );
    const admissions = quotaStore.load().admissions,
      held = (row) =>
        admissions.some(
          (entry) =>
            entry.identities?.includes(`sonarr:episode:${row.id}`) &&
            (['reserved', 'dispatching', 'uncertain'].includes(entry.state) ||
              (entry.state === 'accepted' && Date.now() - Date.parse(entry.acceptedAt) < 5 * 60 * 1000)),
        );
    const episodes = scope.filter(
      (row) =>
        !row.hasFile &&
        !queued(row) &&
        !held(row) &&
        (!row.airDateUtc || Date.parse(row.airDateUtc) <= Date.now()),
    );
    return {
      cost: episodes.length,
      identities: episodes.map((row) => `sonarr:episode:${row.id}`),
      episodeIds: episodes.map((row) => Number(row.id)),
      existing,
    };
  }
  const rows = (item.seasons || []).filter(selected),
    identities = [];
  if (!rows.length)
    throw Object.assign(new Error('Sonarr has not supplied the season list.'), {
      statusCode: 409,
      code: 'QUOTA_SCOPE_UNKNOWN',
    });
  for (const row of rows) {
    const count = Number(
      row.statistics?.totalEpisodeCount || row.statistics?.episodeCount || row.episodeCount || 0,
    );
    if (!Number.isInteger(count) || count < 1)
      throw Object.assign(
        new Error('Sonarr has not supplied complete episode counts. Refresh and try again.'),
        { statusCode: 409, code: 'QUOTA_SCOPE_UNKNOWN' },
      );
    const base = `series:${item.tvdbId || titleKey(item.title)}:season:${row.seasonNumber}`;
    identities.push(...Array.from({ length: count }, (_, index) => `${base}:episode:${index + 1}`));
  }
  return {
    cost: identities.length,
    identities,
    episodeIds: [],
    existing: null,
    expectedCount: identities.length,
  };
}
function quotaPlanSignature(plan) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([...plan.identities].sort()))
    .digest('hex');
}
async function submitCollectionRequest(req, ref, user, operationId) {
  if (ref.submission) return ref.submission;
  if (ref.submitting) return ref.submitting;
  ref.submitting = (async () => {
    const plan = await collectionRequestPlan(ref.item, true);
    if (quotaPlanSignature(plan) !== ref.preview.signature || plan.collectionId !== ref.preview.collectionId)
      throw Object.assign(
        new Error('The missing collection movies changed. Review the updated list before confirming.'),
        { statusCode: 409, code: 'REQUEST_SCOPE_CHANGED' },
      );
    const results = [];
    for (const item of plan.items.filter((row) => row.status === 'requestable')) {
      try {
        const result = await submitRequest(req, item, user, 'collection_movie_requested', {
          operationId: crypto.createHash('sha256').update(`${operationId}:${item.tmdbId}`).digest('hex'),
        });
        results.push({ tmdbId: item.tmdbId, title: item.title, ...result });
      } catch {
        results.push({
          tmdbId: item.tmdbId,
          title: item.title,
          accepted: false,
          needsAttention: true,
          message:
            'This movie could not be confirmed. The administrator can review its request before retrying.',
        });
      }
    }
    const accepted = results.filter((row) => row.accepted).length,
      pending = results.filter((row) => row.pendingApproval).length,
      failed = results.filter((row) => row.needsAttention).length;
    ref.submission = {
      ok: true,
      accepted: accepted > 0,
      pendingApproval: pending > 0,
      needsAttention: failed > 0,
      results,
      message: `${accepted} movie request${accepted === 1 ? '' : 's'} accepted; ${pending} awaiting approval; ${failed} need attention. Existing files and active downloads were skipped.`,
    };
    return ref.submission;
  })();
  try {
    return await ref.submitting;
  } finally {
    ref.submitting = null;
  }
}
function saveAdmissionRequest(record) {
  const records = loadRequests();
  const index = records.findIndex((row) => row.id === record.id);
  if (index < 0) return saveRequest(record);
  if (records[index].status !== 'pending_approval' || records[index].requestedBy !== record.requestedBy)
    throw new Error('The reserved request ID is already in use.');
  records[index] = { createdAt: new Date().toISOString(), ...record };
  writeRequests(records);
}

function acceptReconciledAdmission(admission, arrId, episodeIds = []) {
  const records = loadRequests(),
    service = services[admission.metadata?.service];
  if (!admission.requestId) {
    const saved = legacyHistoryMatch(admission, records, services, quotaStore, arrId);
    if (saved)
      return quotaStore.transition(admission.id, 'accepted', {
        arrId,
        requestId: saved.id,
        acceptedAt: saved.createdAt,
        reconciliation: 'legacy_history_match',
      });
  }
  const requestId = admission.requestId || crypto.randomUUID();
  const existing = records.find((row) => row.id === requestId);
  if (
    existing &&
    (existing.requestedBy !== admission.userId ||
      existing.service !== service?.label ||
      !sameRequestIdentity(existing, { ...admission.metadata, kind: service.type }))
  )
    throw Object.assign(new Error('The held request identity changed. Review it before retrying.'), {
      statusCode: 409,
    });
  if (!admission.requestId) quotaStore.transition(admission.id, admission.state, { requestId });
  const record = {
    id: requestId,
    reconciliationRequired: false,
    failureReason: null,
    tmdbId: admission.metadata?.tmdbId || null,
    tvdbId: admission.metadata?.tvdbId || null,
    title: admission.metadata?.title || 'Recovered request',
    service: service?.label || admission.metadata?.service || 'ARR',
    createdAt: existing?.createdAt || new Date().toISOString(),
    status: 'accepted',
    displayStatus: 'accepted',
    arrId,
    allSeasons: admission.metadata?.allSeasons === true,
    requestedSeason: admission.metadata?.seasonNumber ?? null,
    seasonNumber: admission.metadata?.seasonNumber ?? null,
    requestedBy: admission.userId,
    requestedByName: existing?.requestedByName || null,
    episodeIds,
  };
  if (existing)
    writeRequests(records.map((item) => (item.id === existing.id ? { ...item, ...record } : item)));
  else saveRequest(record);
  return quotaStore.transition(admission.id, 'accepted', {
    arrId,
    requestId,
    reconciledAt: new Date().toISOString(),
    reconciliation: 'canonical_arr_match',
  });
}
function releaseReconciledAdmission(admission, reconciliation) {
  const records = loadRequests();
  const record = records.find(
    (row) => row.id === admission.requestId && row.requestedBy === admission.userId,
  );
  if (record?.reconciliationRequired) {
    record.reconciliationRequired = false;
    writeRequests(records);
  }
  return quotaStore.transition(admission.id, 'released', {
    reconciledAt: new Date().toISOString(),
    reconciliation,
  });
}

async function reconcileQuotaAdmission(admission) {
  if (admission) admission = quotaStore.admissionById(admission.id);
  if (!admission) return { state: 'missing', guidance: 'The quota admission no longer exists.' };
  if (admission.state === 'accepted') return { state: 'accepted', admission };
  if (admission.state === 'released')
    return {
      state: 'released',
      admission,
      guidance: 'The prior attempt was safely released. Retry with a new idempotency key.',
    };
  const metadata = admission.metadata || {},
    service = services[metadata.service];
  if (!service || !['radarr', 'sonarr'].includes(service.id))
    return {
      state: admission.state,
      admission,
      guidance: 'Owner review is required because the ARR service identity is unavailable.',
    };
  let library;
  try {
    const response = await api(service, service.library);
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data))
      return {
        state: admission.state,
        admission,
        guidance: `${service.label} inventory is unavailable; the admission remains charged.`,
      };
    library = response.data;
  } catch {
    return {
      state: admission.state,
      admission,
      guidance: `${service.label} inventory is unavailable; the admission remains charged.`,
    };
  }
  if (service.id === 'radarr') {
    const tmdbId = Number(metadata.tmdbId || String(admission.identities?.[0] || '').split(':')[1]),
      match =
        library.find((row) => Number.isFinite(tmdbId) && Number(row.tmdbId) === tmdbId) ||
        library.find((row) => metadata.arrId && Number(row.id) === Number(metadata.arrId));
    if (match && (Number(match.tmdbId) !== tmdbId || !Number.isSafeInteger(match.id) || match.id < 1))
      return {
        state: admission.state,
        admission,
        guidance: 'The Radarr identity changed. Review the held movie.',
      };
    if (match && metadata.existing && !match.hasFile) {
      try {
        const queue = await requestQueueRows(service);
        const command = admission.searchCommandId
          ? await api(service, `/api/v3/command/${admission.searchCommandId}`)
          : null;
        const searched =
          command?.status === 200 &&
          ['queued', 'started', 'completed'].includes(command.data?.status) &&
          command.data?.body?.movieIds?.includes(Number(match.id));
        if (!searched && !queue.some((row) => Number(row.movieId) === Number(match.id)))
          return {
            state: admission.state,
            admission,
            guidance:
              'The movie already existed. Monitoring alone does not confirm a search; the admission remains held for owner review.',
          };
      } catch {
        return {
          state: admission.state,
          admission,
          guidance: 'The movie search outcome could not be verified; the admission remains held.',
        };
      }
    }
    if (match) {
      const accepted = acceptReconciledAdmission(admission, match.id, []);
      return {
        state: 'accepted',
        admission: accepted,
        guidance: 'Radarr contains the exact movie; no second request was sent.',
      };
    }
    const released = releaseReconciledAdmission(admission, 'canonical_arr_absent');
    return {
      state: 'released',
      admission: released,
      guidance:
        'Radarr confirms the exact movie is absent. Quota was released; retry with a new idempotency key.',
    };
  }
  const series =
    library.find((row) => metadata.tvdbId && Number(row.tvdbId) === Number(metadata.tvdbId)) ||
    library.find((row) => metadata.arrId && Number(row.id) === Number(metadata.arrId));
  if (!series) {
    const released = releaseReconciledAdmission(admission, 'canonical_arr_absent');
    return {
      state: 'released',
      admission: released,
      guidance:
        'Sonarr confirms the exact series is absent. Quota was released; retry with a new idempotency key.',
    };
  }
  if (
    (metadata.tvdbId && Number(series.tvdbId) !== Number(metadata.tvdbId)) ||
    !Number.isSafeInteger(series.id) ||
    series.id < 1
  )
    return {
      state: admission.state,
      admission,
      guidance: 'The Sonarr identity changed. Review the held series.',
    };
  let episodes;
  try {
    const response = await api(service, `/api/v3/episode?seriesId=${encodeURIComponent(series.id)}`);
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.data))
      return {
        state: admission.state,
        admission,
        guidance: 'Sonarr episode state is unavailable; the admission remains charged.',
      };
    episodes = response.data;
  } catch {
    return {
      state: admission.state,
      admission,
      guidance: 'Sonarr episode state is unavailable; the admission remains charged.',
    };
  }
  const exactIds = (admission.identities || [])
    .map((identity) => /^sonarr:episode:(\d+)$/.exec(identity)?.[1])
    .filter(Boolean)
    .map(Number);
  const targets = exactIds.length
    ? exactIds.map((id) => episodes.find((row) => Number(row.id) === id)).filter(Boolean)
    : episodes.filter((row) =>
        metadata.allSeasons === true
          ? Number(row.seasonNumber) > 0
          : Number(row.seasonNumber) === Number(metadata.seasonNumber),
      );
  if (!targets.length || (exactIds.length && targets.length !== exactIds.length))
    return {
      state: admission.state,
      admission,
      guidance:
        'Sonarr did not return every exact episode identity; the admission remains charged for owner review.',
    };
  if (metadata.episodeLookupPending) {
    if (
      Number(series.id) !== Number(metadata.arrId) ||
      Number(series.tvdbId) !== Number(metadata.tvdbId) ||
      !targets.every((row) => row.monitored === false && !row.hasFile)
    )
      return {
        state: admission.state,
        admission,
        guidance: 'Review the newly added series in Sonarr. No search was confirmed.',
      };
    const released = releaseReconciledAdmission(admission, 'series_created_unmonitored');
    return {
      state: 'released',
      admission: released,
      guidance:
        'The new series remains in Sonarr. No monitoring was dispatched. Refresh the episode selection before retrying.',
    };
  }
  if (metadata.searchRequired && !targets.every((row) => row.hasFile)) {
    try {
      const command = admission.searchCommandId
        ? await api(service, `/api/v3/command/${admission.searchCommandId}`)
        : null;
      const searched =
        command?.status === 200 &&
        ['queued', 'started', 'completed'].includes(command.data?.status) &&
        targets.every((row) => command.data?.body?.episodeIds?.includes(Number(row.id)));
      const queue = searched ? [] : await requestQueueRows(service);
      if (
        !searched &&
        !targets.every(
          (row) => row.hasFile || queue.some((entry) => Number(entry.episodeId) === Number(row.id)),
        )
      )
        return {
          state: admission.state,
          admission,
          guidance:
            'Episode monitoring alone does not confirm a search. The request remains held for owner review.',
        };
    } catch {
      return {
        state: admission.state,
        admission,
        guidance: 'The episode search outcome could not be verified; the admission remains held.',
      };
    }
  }
  if (targets.every((row) => row.hasFile || row.monitored)) {
    const accepted = acceptReconciledAdmission(
      admission,
      series.id,
      targets.map((row) => Number(row.id)),
    );
    return {
      state: 'accepted',
      admission: accepted,
      guidance:
        'Sonarr confirms every charged episode is available or monitored; no second request was sent.',
    };
  }
  if (targets.every((row) => !row.monitored)) {
    const released = releaseReconciledAdmission(admission, 'episodes_unmonitored');
    return {
      state: 'released',
      admission: released,
      guidance:
        'Sonarr confirms none of the charged episodes is monitored. Quota was released; retry with a new idempotency key.',
    };
  }
  return {
    state: admission.state,
    admission,
    guidance: 'Sonarr reports a partial episode outcome. The admission remains charged for owner review.',
  };
}
const { quotaStatus, sameRequestIdentity, duplicateRequest, submitRequest } =
  require('./lib/request-admission').createAdmission({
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
    settings: () => runtimeSettings,
  });
function publicAllowanceRequest(item, owner = false) {
  if (!item) return null;
  return {
    id: item.id,
    ...(owner
      ? { userId: item.userId, delivery: item.delivery || { owner: 'not_required', user: 'not_required' } }
      : {}),
    requestedItems: item.requestedItems,
    approvedItems: item.approvedItems || 0,
    state: item.state,
    reason: item.reason,
    windows: item.windows || [],
    requestId: item.requestId || null,
    revision: item.revision,
    createdAt: item.createdAt,
    decidedAt: item.decidedAt || null,
    expiresAt: item.expiresAt || null,
  };
}
function queueAllowanceMessages(item, type) {
  const users = loadUsers(),
    requester = users.find((user) => user.id === item.userId),
    owners = users.filter((user) => user.role === 'owner'),
    state = loadNotificationState();
  if (type === 'submitted') {
    const message = `${requester?.displayName || requester?.username || 'A user'} requested ${item.requestedItems} extra item${item.requestedItems === 1 ? '' : 's'} of download allowance.`;
    for (const owner of owners)
      state.notifications.unshift(
        notificationFor(owner.id, 'allowance', 'Allowance request', message, '#/requests'),
      );
    queueEmail(
      state,
      owners,
      `${runtimeSettings.appName}: allowance request`,
      `${message} Sign in to Provisionarr to review it.`,
      {
        required: true,
        eventKey: `allowance:${item.id}:submitted`,
        allowanceRequestId: item.id,
        allowanceAudience: 'owner',
      },
    );
  } else {
    const approved = item.approvedItems || 0,
      message = approved
        ? `Your request for extra allowance was ${item.state === 'partially_approved' ? 'partially approved' : 'approved'} for ${approved} item${approved === 1 ? '' : 's'}.`
        : 'Your request for extra allowance was declined.';
    if (requester)
      state.notifications.unshift(
        notificationFor(requester.id, 'allowance', 'Allowance decision', message, '#/requests'),
      );
    for (const owner of owners)
      state.notifications.unshift(
        notificationFor(
          owner.id,
          'allowance',
          'Allowance decision recorded',
          `${requester?.displayName || requester?.username || 'User'}: ${message}`,
          '#/requests',
        ),
      );
    queueEmail(state, requester ? [requester] : [], 'Provisionarr allowance decision', message, {
      eventKey: `allowance:${item.id}:decision:user`,
      allowanceRequestId: item.id,
      allowanceAudience: 'user',
    });
    queueEmail(
      state,
      owners,
      `${runtimeSettings.appName}: allowance decision recorded`,
      `${requester?.displayName || requester?.username || 'User'}: ${message}`,
      {
        required: true,
        eventKey: `allowance:${item.id}:decision:owner`,
        allowanceRequestId: item.id,
        allowanceAudience: 'owner',
      },
    );
  }
  saveNotificationState(state);
  if (!owners.some((owner) => owner.email)) quotaStore.markDelivery(item.id, 'owner', 'failed');
  if (type !== 'submitted' && (!requester?.email || requester.preferences?.notifications === false))
    quotaStore.markDelivery(item.id, 'user', 'not_required');
}

function arrError(data) {
  return Array.isArray(data)
    ? data
        .map((x) => x.errorMessage || x.message || x.propertyName)
        .filter(Boolean)
        .join('; ')
    : data?.message || data?.error || 'Unknown ARR API error';
}

async function findExistingSeries(item) {
  const s = services.sonarr;
  const r = await api(s, s.library);
  if (r.status < 200 || r.status >= 300 || !Array.isArray(r.data))
    throw Object.assign(new Error('Sonarr inventory is unavailable. Refresh and try again.'), {
      code: 'QUOTA_SCOPE_UNKNOWN',
    });
  return (
    r.data.find((x) =>
      item.tvdbId
        ? Number(x.tvdbId) === Number(item.tvdbId)
        : item.arrId
          ? Number(x.id) === Number(item.arrId)
          : titleKey(canonicalTitle(x.title)) === titleKey(canonicalTitle(item.title)),
    ) || null
  );
}

function seasonList(seasons, target, preserveOthers) {
  const list = Array.isArray(seasons) ? seasons.map((x) => ({ ...x })) : [];
  const found = list.some((x) => Number(x.seasonNumber) === Number(target));
  const result = list.map((x) =>
    Number(x.seasonNumber) === Number(target)
      ? { ...x, monitored: true }
      : preserveOthers
        ? x
        : { ...x, monitored: false },
  );
  if (!found) result.push({ seasonNumber: Number(target), monitored: true });
  return result;
}

async function createRequest(item, requester = null, ignoreRequestId = null, quotaPlan = null) {
  const s = services[item.serviceId];
  if (!s) throw new Error('Unknown ARR service');
  const requestedSeason =
    item.kind === 'series' && item.seasonNumber !== null && item.seasonNumber !== undefined
      ? Number(item.seasonNumber)
      : null;
  const duplicate = requester ? duplicateRequest(item, requester, ignoreRequestId) : null;
  if (duplicate)
    return {
      ok: true,
      accepted: true,
      alreadyRequested: true,
      title: item.title,
      service: s.label,
      requestId: duplicate.id,
      message: 'This title is already in your requests.',
    };
  let arrId = item.arrId || null;

  if (s.type === 'series' && (requestedSeason !== null || item.allSeasons === true)) {
    const plan = quotaPlan || (await episodeQuotaPlan(item)),
      existing = plan.existing || (await findExistingSeries(item));
    if (plan.cost === 0 && existing) {
      const requestId = quotaPlan?.requestId || crypto.randomUUID();
      saveAdmissionRequest({
        id: requestId,
        tmdbId: item.tmdbId || null,
        tvdbId: item.tvdbId || null,
        title: item.title,
        service: s.label,
        createdAt: new Date().toISOString(),
        status: 'accepted',
        arrId: existing.id,
        requestedSeason,
        seasonNumber: requestedSeason,
        requestedBy: requester?.id || null,
        requestedByName: requester?.displayName || requester?.username || null,
        episodeIds: [],
      });
      return {
        ok: true,
        accepted: true,
        alreadyMonitored: true,
        title: item.title,
        service: s.label,
        arrId: existing.id,
        requestId,
        seasonNumber: requestedSeason,
        message: `Season ${requestedSeason} is already monitored or available.`,
      };
    }
    let episodeIds = plan.episodeIds || [];
    if (existing) {
      arrId = existing.id;
    } else {
      const cfg = await settings(s);
      if (!cfg.rootFolderPath) {
        const error = new Error(`No root folder configured in ${s.label}`);
        error.quotaRelease = true;
        throw error;
      }
      const seasons = (item.seasons || []).map((row) => ({ ...row, monitored: false }));
      if (requestedSeason !== null && !seasons.some((row) => Number(row.seasonNumber) === requestedSeason))
        seasons.push({ seasonNumber: requestedSeason, monitored: false });
      const body = {
        title: item.title,
        tvdbId: item.tvdbId,
        year: item.year,
        qualityProfileId: cfg.qualityProfileId,
        rootFolderPath: cfg.rootFolderPath,
        monitored: false,
        seasons,
        seasonFolder: true,
        addOptions: { searchForMissingEpisodes: false },
      };
      const added = await api(s, '/api/v3/series', 'POST', body);
      if (added.status < 200 || added.status >= 300) {
        console.error(`ARR request rejected by ${s.label} (${added.status}): ${arrError(added.data)}`);
        const error = new Error(`${s.label} rejected the request: ${arrError(added.data)}`);
        error.quotaRelease = true;
        throw error;
      }
      arrId = added.data?.id || null;
      if (!Number.isSafeInteger(arrId) || arrId < 1)
        throw new Error('Sonarr did not confirm the new series ID.');
      if (plan.admissionId) {
        plan.metadata = { ...plan.metadata, arrId, episodeLookupPending: true };
        quotaStore.transition(plan.admissionId, 'dispatching', { metadata: plan.metadata });
      }
      const episodes = await api(s, `/api/v3/episode?seriesId=${encodeURIComponent(arrId)}`);
      if (episodes.status < 200 || episodes.status >= 300 || !Array.isArray(episodes.data))
        throw new Error(
          `Sonarr added ${item.title} without returning a complete episode list. It remains unmonitored.`,
        );
      const target = episodes.data.filter(
        (row) =>
          (item.allSeasons === true
            ? Number(row.seasonNumber) > 0
            : Number(row.seasonNumber) === requestedSeason) &&
          !row.hasFile &&
          !row.monitored &&
          Number.isInteger(Number(row.id)) &&
          (!row.airDateUtc || Date.parse(row.airDateUtc) <= Date.now()),
      );
      episodeIds = target.map((row) => Number(row.id));
      if (
        target.length !== plan.expectedCount ||
        new Set(episodeIds).size !== target.length ||
        episodeIds.some((id) => id < 1)
      )
        throw new Error(`Sonarr added ${item.title}, but the episode scope changed. It remains unmonitored.`);
    }
    if (!episodeIds.length)
      throw Object.assign(new Error('Sonarr did not return finite missing episode identities.'), {
        code: 'QUOTA_SCOPE_UNKNOWN',
      });
    if (plan.admissionId) {
      plan.episodeIds = episodeIds;
      plan.metadata = { ...plan.metadata, episodeLookupPending: false };
      quotaStore.transition(plan.admissionId, 'dispatching', {
        metadata: plan.metadata,
        identities: episodeIds.map((id) => `sonarr:episode:${id}`),
      });
    }
    const monitor = await api(s, '/api/v3/episode/monitor', 'PUT', { episodeIds, monitored: true });
    if (monitor.status < 200 || monitor.status >= 300)
      throw new Error(`Sonarr could not monitor the selected missing episodes: ${arrError(monitor.data)}`);
    const command = await api(s, '/api/v3/command', 'POST', { name: 'EpisodeSearch', episodeIds });
    if (command.status < 200 || command.status >= 300)
      throw new Error(
        `Sonarr is monitoring the selected episodes, but could not start their search: ${arrError(command.data)}`,
      );
    if (plan.admissionId)
      quotaStore.transition(plan.admissionId, 'dispatching', { searchCommandId: command.data?.id || null });
    const requestId = quotaPlan?.requestId || crypto.randomUUID();
    saveAdmissionRequest({
      id: requestId,
      tmdbId: item.tmdbId || null,
      tvdbId: item.tvdbId || null,
      title: item.title,
      service: s.label,
      createdAt: new Date().toISOString(),
      status: 'accepted',
      arrId,
      allSeasons: item.allSeasons === true,
      requestedSeason,
      seasonNumber: requestedSeason,
      requestedBy: requester?.id || null,
      requestedByName: requester?.displayName || requester?.username || null,
      episodeIds,
    });
    return {
      ok: true,
      accepted: true,
      title: item.title,
      service: s.label,
      arrId,
      requestId,
      seasonNumber: requestedSeason,
      episodeIds,
      seasonSearchStarted: true,
      message: `${episodeIds.length} missing episode${episodeIds.length === 1 ? ' is' : 's are'} monitored and queued for search.`,
    };
  }

  if (s.type === 'series')
    throw Object.assign(new Error('Choose a season or All seasons before requesting this show.'), {
      quotaRelease: true,
      code: 'QUOTA_SCOPE_UNKNOWN',
    });
  if (quotaPlan?.existing) {
    const current = await api(s, `/api/v3/movie/${quotaPlan.existing.id}`);
    if (current.status < 200 || current.status >= 300 || Number(current.data?.tmdbId) !== Number(item.tmdbId))
      throw Object.assign(new Error('The existing movie changed; refresh before requesting.'), {
        quotaRelease: true,
        code: 'REQUEST_SCOPE_CHANGED',
      });
    if (current.data.hasFile)
      throw Object.assign(new Error('The movie is now available; no new download was started.'), {
        quotaRelease: true,
        code: 'REQUEST_SCOPE_CHANGED',
      });
    const monitored = await api(s, `/api/v3/movie/${current.data.id}`, 'PUT', {
      ...current.data,
      monitored: true,
    });
    if (monitored.status < 200 || monitored.status >= 300)
      throw new Error('Radarr could not update the existing movie.');
    const readback = await api(s, `/api/v3/movie/${current.data.id}`);
    if (
      readback.status < 200 ||
      readback.status >= 300 ||
      readback.data?.monitored !== true ||
      Number(readback.data?.tmdbId) !== Number(item.tmdbId)
    )
      throw new Error('Radarr movie monitoring could not be verified.');
    const command = await api(s, '/api/v3/command', 'POST', {
      name: 'MoviesSearch',
      movieIds: [current.data.id],
    });
    if (command.status < 200 || command.status >= 300)
      throw new Error('The movie is monitored, but its search could not be confirmed.');
    if (quotaPlan.admissionId)
      quotaStore.transition(quotaPlan.admissionId, 'dispatching', {
        searchCommandId: command.data?.id || null,
      });
    const requestId = quotaPlan?.requestId || crypto.randomUUID();
    saveAdmissionRequest({
      id: requestId,
      tmdbId: item.tmdbId || null,
      tvdbId: item.tvdbId || null,
      title: item.title,
      service: s.label,
      createdAt: new Date().toISOString(),
      status: 'accepted',
      arrId: current.data.id,
      requestedBy: requester?.id || null,
      requestedByName: requester?.displayName || requester?.username || null,
    });
    return {
      ok: true,
      accepted: true,
      title: item.title,
      service: s.label,
      arrId: current.data.id,
      requestId,
      message: 'The existing movie is monitored and its search was accepted.',
    };
  }
  const cfg = await settings(s);
  if (!cfg.rootFolderPath) {
    const error = new Error(`No root folder configured in ${s.label}`);
    error.quotaRelease = true;
    throw error;
  }
  const body =
    s.type === 'series'
      ? {
          title: item.title,
          tvdbId: item.tvdbId,
          year: item.year,
          qualityProfileId: cfg.qualityProfileId,
          rootFolderPath: cfg.rootFolderPath,
          monitored: true,
          seasonFolder: true,
          addOptions: { searchForMissingEpisodes: runtimeSettings.autoSearch !== false },
        }
      : {
          title: item.title,
          tmdbId: item.tmdbId,
          year: item.year,
          qualityProfileId: cfg.qualityProfileId,
          rootFolderPath: cfg.rootFolderPath,
          monitored: true,
          addOptions: { searchForMovie: runtimeSettings.autoSearch !== false },
        };
  const r = await api(s, `/api/v3/${s.type}`, 'POST', body);
  if (r.status < 200 || r.status >= 300) {
    const detail = arrError(r.data);
    console.error(`ARR request rejected by ${s.label} (${r.status}): ${detail}`);
    const error = new Error(`${s.label} rejected the request: ${detail}`);
    error.quotaRelease = true;
    throw error;
  }
  const requestId = quotaPlan?.requestId || crypto.randomUUID();
  saveAdmissionRequest({
    id: requestId,
    tmdbId: item.tmdbId || null,
    tvdbId: item.tvdbId || null,
    title: item.title,
    service: s.label,
    createdAt: new Date().toISOString(),
    status: 'accepted',
    arrId: r.data?.id || null,
    requestedBy: requester?.id || null,
    requestedByName: requester?.displayName || requester?.username || null,
  });
  return {
    ok: true,
    accepted: true,
    title: item.title,
    service: s.label,
    arrId: r.data?.id || null,
    requestId,
    profile: cfg.qualityProfileName,
  };
}
async function route(req, res, pathname, query) {
  if (!authorized(req)) return json(res, 401, { error: 'Access code required' });
  const rateBucket = pathname.startsWith('/api/images/') ? 'images' : req.method === 'GET' ? 'read' : 'write',
    rateLimit = rateBucket === 'images' ? 1200 : rateBucket === 'read' ? 600 : 120;
  if (limited(req, rateBucket, rateLimit))
    return json(
      res,
      429,
      { error: 'Provisionarr is busy. Please wait a moment and try again.', code: 'RATE_LIMITED' },
      { 'retry-after': '60' },
    );
  if (pathname === '/api/passkeys' || pathname.startsWith('/api/passkeys/'))
    return passkeyRoute(req, res, pathname);
  if (pathname === '/api/bootstrap' && req.method === 'GET') {
    const s = sessionFor(req),
      users = loadUsers();
    return json(res, 200, {
      appName: runtimeSettings.appName,
      adminConfigured: users.some((x) => x.role === 'owner'),
      authenticated: Boolean(s),
      ownerAuthenticated: s?.role === 'owner',
      ...(webauthnConfig.enabled && req.headers.host === passkeyHost
        ? { passkeysEnabled: true, passkeyRpName: webauthnConfig.rpName }
        : {}),
      ...(s?.role === 'owner' ? { setupMode: runtimeSettings.setupMode || '' } : {}),
      user: safeUser(s?.user),
      csrf: s?.csrf || null,
    });
  }
  if (pathname === '/api/admin/setup' && req.method === 'POST') {
    if (!OWNER_SETUP_TOKEN || loadUsers().some((x) => x.role === 'owner'))
      return json(res, 409, { error: 'Owner account is already configured.' });
    if (limited(req, 'owner-setup', 5, 15 * 60 * 1000))
      return json(res, 429, { error: 'Too many setup attempts.' });
    const body = await readBody(req),
      users = loadUsers();
    if (users.some((x) => x.role === 'owner'))
      return json(res, 409, { error: 'Owner account is already configured.' });
    const provided = Buffer.from(String(body.setupToken || '')),
      expected = Buffer.from(OWNER_SETUP_TOKEN);
    const ok = provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
    if (!ok) return json(res, 403, { error: 'Setup token is incorrect.' });
    if (String(body.password || '').length < 10)
      return json(res, 400, { error: 'Use at least 10 characters.' });
    const username =
        String(body.username || 'owner')
          .toLowerCase()
          .replace(/[^a-z0-9._-]/g, '')
          .slice(0, 32) || 'owner',
      record = passwordHash(String(body.password)),
      owner = {
        id: crypto.randomUUID(),
        username,
        displayName: String(body.displayName || 'Owner').slice(0, 60),
        email: String(body.email || '').slice(0, 160),
        role: 'owner',
        ...record,
        createdAt: new Date().toISOString(),
        preferences: {},
      };
    saveUsers([...users, owner]);
    atomicWriteJson(ADMIN_FILE, record);
    try {
      fs.unlinkSync(SETUP_TOKEN_FILE);
    } catch {}
    const session = newSession(req, owner);
    audit(req, 'owner_setup', { userId: owner.id });
    return json(
      res,
      201,
      { ok: true, user: safeUser(owner), csrf: session.csrf },
      { 'set-cookie': session.cookie },
    );
  }
  if ((pathname === '/api/auth/login' || pathname === '/api/admin/login') && req.method === 'POST') {
    if (limited(req, 'login', 8, 15 * 60 * 1000))
      return json(res, 429, { error: 'Too many login attempts. Try again later.' });
    const body = await readBody(req),
      username = String(body.username || 'owner').toLowerCase();
    if (limitedKey(`account:login:${username}`, 12, 15 * 60 * 1000))
      return json(res, 429, { error: 'Too many login attempts. Try again later.' });
    const user = loadUsers().find((x) => x.username.toLowerCase() === username);
    if (!user || !passwordValid(String(body.password || ''), user)) {
      audit(req, 'login_failed', { username });
      return json(res, 401, { error: 'Username or password is incorrect.' });
    }
    const session = newSession(req, user);
    audit(req, 'login', { userId: user.id });
    return json(
      res,
      200,
      { ok: true, user: safeUser(user), csrf: session.csrf },
      { 'set-cookie': session.cookie },
    );
  }
  if ((pathname === '/api/auth/logout' || pathname === '/api/admin/logout') && req.method === 'POST') {
    const s = requireUser(req, res, true);
    if (!s) return;
    revokeSessions((session, key) => key === s.key);
    audit(req, 'logout', { userId: s.user.id });
    return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req, '', 0) });
  }
  if (pathname === '/api/admin/catalog' && req.method === 'GET') {
    const s = requireAdmin(req, res);
    if (!s) return;
    const payload = await adminCatalogSnapshot(query.type, query.view);
    audit(req, 'admin_catalog_read', {
      userId: s.user.id,
      type: payload.type,
      view: payload.view,
      count: payload.items.length,
    });
    return json(res, 200, payload);
  }
  if (pathname === '/api/admin/catalog/preview' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const plan = await previewAdminCatalogChange(await readBody(req), s);
    audit(req, 'admin_catalog_preview', {
      userId: s.user.id,
      type: plan.type,
      action: plan.action,
      itemId: plan.itemId,
    });
    return json(res, 200, { plan });
  }
  if (pathname === '/api/admin/catalog/confirm' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    fixtureAdminGate();
    const body = await readBody(req),
      plan = adminCatalogPlans.get(String(body.planId || ''));
    if (!plan || plan.expires < Date.now() || plan.userId !== s.user.id || plan.used)
      return json(res, 409, {
        error: 'The catalog preview expired. Review the item again.',
        code: 'CATALOG_PLAN_EXPIRED',
      });
    audit(req, 'admin_catalog_confirmation_blocked', {
      userId: s.user.id,
      type: plan.type,
      action: plan.action,
      itemId: plan.itemId,
    });
    return json(res, 409, {
      error: 'Catalog changes are preview-only. No upstream write was made.',
      code: 'CATALOG_WRITES_LOCKED',
      plan: { id: plan.id, before: plan.before, after: plan.after },
    });
  }
  if (pathname === '/api/admin/catalog/monitor/preview' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const plan = await previewFixtureMonitor(await readBody(req), s);
    audit(req, 'admin_catalog_monitor_fixture_preview', {
      userId: s.user.id,
      type: plan.type,
      itemId: plan.itemId,
      outcome: 'FIXTURE_PREVIEW',
    });
    return json(res, 200, { plan });
  }
  if (pathname === '/api/admin/catalog/monitor/confirm' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    return json(res, 200, await confirmFixtureMonitor(await readBody(req), s, req));
  }
  if (pathname === '/api/admin/settings' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const [tv, movies, mediaUsers] = await Promise.all([
      api(services.sonarr, '/api/v3/qualityprofile').catch(() => ({ data: [] })),
      api(services.radarr, '/api/v3/qualityprofile').catch(() => ({ data: [] })),
      embyUsers().catch(() => []),
    ]);
    return json(res, 200, {
      settings: publicSettings(),
      profiles: {
        tv: (tv.data || []).map((x) => ({ id: x.id, name: x.name })),
        movies: (movies.data || []).map((x) => ({ id: x.id, name: x.name })),
      },
      embyUsers: mediaUsers,
    });
  }
  if (pathname === '/api/admin/settings' && req.method === 'PUT') {
    if (!requireAdmin(req, res, true)) return;
    const body = await readBody(req),
      allowed = [
        'appName',
        'minFreeGb',
        'minFreePercent',
        'movieQualityProfileId',
        'tvQualityProfileId',
        'autoSearch',
        'allowUserRefetch',
        'userAutoApprove',
        'userActiveRequestLimit',
        'userRequestLimitHourly',
        'userRequestLimit12Hours',
        'userRequestLimit24Hours',
        'pauseRequestsWhenStorageLow',
        'discoveryLimit',
        'notificationsEnabled',
        'notifyAvailable',
        'notifyFailed',
        'notifyDiskLow',
        'smtpHost',
        'smtpPort',
        'smtpSecure',
        'smtpUser',
        'smtpPass',
        'smtpFrom',
      ];
    const next = { ...runtimeSettings };
    for (const key of allowed)
      if (Object.prototype.hasOwnProperty.call(body, key) && !(key === 'smtpPass' && body[key] === ''))
        next[key] = body[key];
    next.appName = String(next.appName || 'Provisionarr').slice(0, 40);
    next.minFreeGb = Math.max(1, Math.min(5000, Number(next.minFreeGb) || 50));
    next.minFreePercent = Math.max(1, Math.min(95, Number(next.minFreePercent) || 15));
    next.userActiveRequestLimit = Math.max(1, Math.min(20, Number(next.userActiveRequestLimit) || 3));
    next.userRequestLimitHourly = quotaLimit(next.userRequestLimitHourly);
    next.userRequestLimit12Hours = quotaLimit(next.userRequestLimit12Hours);
    next.userRequestLimit24Hours = quotaLimit(next.userRequestLimit24Hours);
    next.discoveryLimit = Math.max(4, Math.min(24, Number(next.discoveryLimit) || 12));
    next.smtpHost = String(next.smtpHost || '').slice(0, 253);
    next.smtpPort = Math.max(1, Math.min(65535, Number(next.smtpPort) || 587));
    next.smtpUser = String(next.smtpUser || '').slice(0, 253);
    next.smtpPass = String(next.smtpPass || '').slice(0, 1024);
    next.smtpFrom = String(next.smtpFrom || '').slice(0, 253);
    saveSettings(next);
    audit(req, 'settings_updated', {
      fields: Object.keys(body).filter((key) => allowed.includes(key) && key !== 'smtpPass'),
    });
    return json(res, 200, { ok: true, settings: publicSettings() });
  }
  if (pathname === '/api/admin/orchestration/inventory' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, await orchestrationInventory());
  }
  if (pathname === '/api/admin/orchestration/mode' && req.method === 'PUT') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 1024),
      mode = String(body.mode || '');
    if (!['existing', 'managed'].includes(mode))
      return json(res, 400, { error: 'Choose an existing stack or a managed stack.' });
    saveSettings({ ...runtimeSettings, setupMode: mode });
    audit(req, 'orchestration_mode_selected', { userId: s.user.id, mode });
    return json(res, 200, { ok: true, mode });
  }
  if (pathname === '/api/admin/installer/compose' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 8192),
      bundle = stackBundle(body);
    audit(req, 'stack_bundle_generated', {
      userId: s.user.id,
      services: ['sonarr', 'radarr', 'prowlarr', 'qbittorrent'],
    });
    return json(res, 200, { generatedAt: new Date().toISOString(), bundle });
  }
  if (
    /^\/api\/admin\/orchestration\/connections\/(sonarr|radarr|prowlarr)$/.test(pathname) &&
    req.method === 'PUT'
  ) {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 8192);
    return json(res, 200, await updateOrchestrationConnection(req, pathname.split('/').pop(), body, s));
  }
  if (pathname === '/api/admin/orchestration/connections/qbittorrent' && req.method === 'PUT') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 8192);
    return json(res, 200, await updateQbittorrentConnection(req, body, s));
  }
  if (pathname === '/api/admin/orchestration/bootstrap/plan' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 16384);
    return json(res, 200, await previewBootstrapPlan(body, s));
  }
  if (
    /^\/api\/admin\/orchestration\/bootstrap\/plans\/[a-f0-9-]{36}\/apply$/.test(pathname) &&
    req.method === 'POST'
  ) {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    return json(res, 200, await applyBootstrapPlan(req, pathname.split('/')[6], s));
  }
  if (pathname === '/api/admin/orchestration/plan' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 32768),
      snapshot = await currentOrchestrationSnapshot(),
      plan = arrOrchestrator.preview(body.desired || {}, snapshot.current),
      planId = crypto.randomUUID();
    setBounded(
      orchestrationPlans,
      planId,
      {
        plan,
        resources: snapshot.resources,
        userId: s.user.id,
        createdAt: Date.now(),
        expires: Date.now() + 10 * 60 * 1000,
        used: false,
      },
      MAP_LIMITS.orchestrationPlans,
    );
    return json(res, 200, {
      generatedAt: new Date().toISOString(),
      planId,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      canApply: ORCHESTRATION_WRITES_ENABLED,
      plan,
    });
  }
  if (/^\/api\/admin\/orchestration\/plans\/[a-f0-9-]{36}\/apply$/.test(pathname) && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    return json(res, 200, await applyOrchestrationPlan(req, pathname.split('/')[5], s));
  }
  if (pathname === '/api/admin/orchestration/prowlarr/plan' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const body = await readBody(req, 8192);
    return json(res, 200, await previewProwlarrLinks(body, s));
  }
  if (
    /^\/api\/admin\/orchestration\/prowlarr\/plans\/[a-f0-9-]{36}\/apply$/.test(pathname) &&
    req.method === 'POST'
  ) {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    return json(res, 200, await applyProwlarrPlan(req, pathname.split('/')[6], s));
  }
  if (pathname === '/api/admin/orchestration/backups' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, { writesEnabled: ORCHESTRATION_WRITES_ENABLED, backups: orchestrationBackups() });
  }
  if (
    /^\/api\/admin\/orchestration\/backups\/[a-f0-9-]{36}\/rollback$/.test(pathname) &&
    req.method === 'POST'
  ) {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    return json(res, 200, await rollbackOrchestrationBackup(req, pathname.split('/')[5], s));
  }
  if (pathname === '/api/admin/notifications/test' && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const target = s.user.email;
    if (!target) return json(res, 400, { error: 'Add an email address to the owner account first.' });
    let result;
    try {
      result = await sendEmail(
        [target],
        `${runtimeSettings.appName} test notification`,
        'Email notifications are configured correctly.',
      );
    } catch (error) {
      const reason =
        error.code === 'EAUTH'
          ? 'SMTP authentication failed. Check the username and app password.'
          : 'SMTP connection or delivery failed. Check the server, port, and TLS settings.';
      return json(res, 502, { error: reason });
    }
    if (!result.sent) return json(res, 400, { error: result.reason });
    audit(req, 'notification_test_sent', { userId: s.user.id });
    return json(res, 200, { ok: true, message: `Test email accepted for ${target}.` });
  }
  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, await adminOverview());
  }
  if (pathname === '/api/admin/diagnostics' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, await diagnostics());
  }
  if (pathname === '/api/admin/logs' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, { entries: auditEntries(Number(query.limit) || 100) });
  }
  if (pathname === '/api/admin/allowance-requests' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const users = loadUsers(),
      wanted = String(query.state || '');
    const requests = quotaStore
      .listAllowanceRequests()
      .filter((item) => !wanted || item.state === wanted)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const rows = [];
    for (const item of requests) {
      const requester = users.find((user) => user.id === item.userId),
        quota = requester ? await quotaStatus(requester) : null;
      rows.push({
        ...publicAllowanceRequest(item, true),
        requester: requester
          ? { id: requester.id, displayName: requester.displayName, username: requester.username }
          : null,
        quota,
      });
    }
    return json(res, 200, { requests: rows });
  }
  if (pathname === '/api/admin/quota/admissions' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const users = loadUsers(),
      wanted = String(query.state || 'held'),
      admissions = quotaStore
        .admissionsFor()
        .filter(
          (item) =>
            wanted === 'all' ||
            (wanted === 'held'
              ? ['reserved', 'dispatching', 'uncertain'].includes(item.state)
              : item.state === wanted),
        )
        .sort((a, b) => Date.parse(b.reservedAt) - Date.parse(a.reservedAt))
        .map((item) => ({
          id: item.id,
          userId: item.userId,
          user:
            users.find((user) => user.id === item.userId)?.displayName ||
            users.find((user) => user.id === item.userId)?.username ||
            null,
          state: item.state,
          cost: item.cost,
          reservedAt: item.reservedAt,
          acceptedAt: item.acceptedAt || null,
          metadata: item.metadata || {},
          guidance: 'Reconcile against canonical ARR state. Ambiguous or partial results remain charged.',
        }));
    return json(res, 200, { admissions });
  }
  if (/^\/api\/admin\/quota\/admissions\/[^/]+\/reconcile$/.test(pathname) && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const id = pathname.split('/')[5],
      admission = quotaStore.admissionById(id);
    if (!admission) return json(res, 404, { error: 'Quota admission not found.' });
    const result = await withRequestAdmission(admission.userId, admission.metadata || {}, () =>
      reconcileQuotaAdmission(admission),
    );
    audit(req, 'quota_admission_owner_reconciled', {
      quotaAdmissionId: id,
      userId: admission.userId,
      result: result.state,
      actorId: s.user.id,
    });
    return json(res, 200, {
      ok: true,
      state: result.state,
      guidance: result.guidance,
      admission: {
        id: result.admission?.id || id,
        userId: admission.userId,
        state: result.admission?.state || admission.state,
        cost: admission.cost,
        reservedAt: admission.reservedAt,
        metadata: admission.metadata || {},
      },
    });
  }
  if (/^\/api\/admin\/allowance-requests\/[^/]+\/decision$/.test(pathname) && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const id = pathname.split('/')[4],
      body = await readBody(req),
      decision = String(body.decision || '');
    if (!['approve', 'deny'].includes(decision)) return json(res, 400, { error: 'Choose approve or deny.' });
    const signature = crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            decision,
            approvedItems: body.approvedItems ?? 0,
            windows: body.windows || null,
            expiresAt: body.expiresAt || null,
            revision: body.revision,
          }),
        )
        .digest('hex'),
      expiresAt = body.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      decided = quotaStore.decideAllowance({
        requestId: id,
        ownerId: s.user.id,
        revision: body.revision,
        decision,
        approvedItems: body.approvedItems,
        windows: Array.isArray(body.windows) ? body.windows : undefined,
        expiresAt,
        signature,
      });
    let dispatch = {
      attempted: false,
      started: false,
      requestId: decided.request.requestId || null,
      message: 'No linked held request.',
    };
    if (!decided.idempotent) {
      queueAllowanceMessages(decided.request, 'decided');
      audit(req, 'allowance_request_decided', {
        allowanceRequestId: id,
        userId: decided.request.userId,
        decision: decided.request.state,
        approvedItems: decided.request.approvedItems,
      });
      if (decided.grant && decided.request.requestId) {
        dispatch = { ...dispatch, attempted: true };
        const records = loadRequests(),
          pending = records.find(
            (record) => record.id === decided.request.requestId && record.status === 'pending_approval',
          ),
          requester = loadUsers().find((user) => user.id === decided.request.userId);
        if (!requester) dispatch.message = 'The original requester no longer exists; no request was started.';
        else if (!pending?.requestItem) dispatch.message = 'The linked held request is no longer pending.';
        else {
          const result = await submitRequest(
            req,
            pending.requestItem,
            requester,
            'allowance_request_dispatched',
            {
              ownerApproved: true,
              ignoreRequestId: pending.id,
              operationId: `allowance:${decided.request.id}:dispatch`,
            },
          ).catch((error) => {
            if (error.code === 'DATA_UNAVAILABLE') throw error;
            audit(req, 'allowance_dispatch_unconfirmed', {
              allowanceRequestId: id,
              userId: decided.request.userId,
            });
            return {
              accepted: false,
              message: 'Allowance approved. Could not confirm dispatch. Check Requests before retrying.',
            };
          });
          dispatch = {
            attempted: true,
            started: Boolean(result.accepted && !result.pendingApproval),
            requestId: result.requestId || pending.id,
            message: result.message || '',
          };
          if (dispatch.started && result.requestId !== pending.id)
            writeRequests(
              loadRequests().filter(
                (record) => record.id !== pending.id || record.status !== 'pending_approval',
              ),
            );
        }
      }
    }
    const grant = decided.grant && quotaStore.load().grants.find((entry) => entry.id === decided.grant.id);
    return json(res, 200, {
      ok: true,
      allowanceRequest: publicAllowanceRequest(decided.request, true),
      grant: grant
        ? {
            id: grant.id,
            totalItems: grant.totalItems,
            remainingItems: grant.remainingItems,
            windows: grant.windows,
            expiresAt: grant.expiresAt,
          }
        : null,
      dispatch,
    });
  }
  if (pathname === '/api/admin/users' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const rows = [];
    for (const user of loadUsers())
      rows.push({
        ...safeUser(user),
        quota: { ...(user.quotaPolicy || {}) },
        quotaEffective: await quotaStatus(user),
      });
    return json(res, 200, { users: rows });
  }
  if (pathname === '/api/admin/users' && req.method === 'POST') {
    if (!requireAdmin(req, res, true)) return;
    const body = await readBody(req),
      users = loadUsers(),
      username = String(body.username || '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, '')
        .slice(0, 32);
    if (username.length < 2) return json(res, 400, { error: 'Username must be at least 2 characters.' });
    if (users.some((x) => x.username === username))
      return json(res, 409, { error: 'That username already exists.' });
    if (String(body.password || '').length < 10)
      return json(res, 400, { error: 'Use at least 10 characters.' });
    const user = {
      id: crypto.randomUUID(),
      username,
      displayName: String(body.displayName || username).slice(0, 60),
      email: String(body.email || '').slice(0, 160),
      role: 'user',
      ...passwordHash(String(body.password)),
      createdAt: new Date().toISOString(),
      preferences: { notifications: true },
    };
    users.push(user);
    saveUsers(users);
    audit(req, 'user_created', { userId: user.id });
    return json(res, 201, { user: safeUser(user) });
  }
  if (/^\/api\/admin\/users\/[^/]+\/quota$/.test(pathname) && req.method === 'PATCH') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const id = pathname.split('/')[4],
      body = await readBody(req),
      users = loadUsers(),
      target = users.find((user) => user.id === id);
    if (!target) return json(res, 404, { error: 'User not found.' });
    if (target.role === 'owner') return json(res, 400, { error: 'The owner remains quota-exempt.' });
    const allowed = new Set(['active', 'hourly', 'twelveHours', 'twentyFourHours']);
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => !allowed.has(key))
    )
      return json(res, 400, { error: 'Quota update contains unsupported fields.' });
    const next = { ...(target.quotaPolicy || {}) };
    for (const [key, value] of Object.entries(body)) {
      if (value === 'inherit') delete next[key];
      else if (key === 'active') {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1 || number > 20)
          return json(res, 400, { error: 'Active request limit must be from 1 to 20.' });
        next.active = number;
      } else next[key] = quotaLimit(value);
    }
    target.quotaPolicy = next;
    saveUsers(users);
    audit(req, 'user_quota_updated', { userId: target.id, changedBy: s.user.id, fields: Object.keys(body) });
    const quota = await quotaStatus(target);
    return json(res, 200, {
      ok: true,
      user: { ...safeUser(target), quota: { ...next }, quotaEffective: quota },
      quota,
    });
  }
  if (/^\/api\/admin\/users\/[^/]+$/.test(pathname) && req.method === 'PATCH') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const id = pathname.split('/').pop(),
      body = await readBody(req),
      embyUserId = String(body.embyUserId || '');
    if (embyUserId) {
      const available = await embyUsers();
      if (!available.some((user) => user.id === embyUserId))
        return json(res, 400, { error: 'That Emby profile is no longer available.' });
    }
    const users = loadUsers(),
      target = users.find((x) => x.id === id);
    if (!target) return json(res, 404, { error: 'User not found.' });
    target.preferences = { ...(target.preferences || {}), embyUserId };
    saveUsers(users);
    for (const key of responseCache.keys())
      if (key.startsWith(`discover:${target.id}:`)) responseCache.delete(key);
    audit(req, 'user_emby_mapping_updated', {
      userId: target.id,
      linked: Boolean(embyUserId),
      changedBy: s.user.id,
    });
    return json(res, 200, { user: safeUser(target) });
  }
  if (/^\/api\/admin\/users\/[^/]+$/.test(pathname) && req.method === 'DELETE') {
    if (!requireAdmin(req, res, true)) return;
    const id = pathname.split('/').pop(),
      users = loadUsers(),
      target = users.find((x) => x.id === id);
    if (!target) return json(res, 404, { error: 'User not found.' });
    if (target.role === 'owner') return json(res, 400, { error: 'The owner account cannot be deleted.' });
    saveUsers(users.filter((x) => x.id !== id));
    try {
      passkeys.removeUser(id);
    } catch {
      try {
        saveUsers(users);
      } catch {
        return json(res, 503, {
          error: 'The account was removed, but passkey cleanup failed. Check saved data before retrying.',
          code: 'USER_DELETE_PARTIAL',
        });
      }
      return json(res, 503, {
        error: 'The account could not be deleted. Check passkey storage.',
        code: 'USER_DELETE_FAILED',
      });
    }
    for (const [key, s] of sessions) if (s.userId === id) sessions.delete(key);
    saveSessions();
    audit(req, 'user_deleted', { userId: id });
    return json(res, 200, { ok: true });
  }
  if (/^\/api\/admin\/requests\/[^/]+\/approve$/.test(pathname) && req.method === 'POST') {
    const s = requireAdmin(req, res, true);
    if (!s) return;
    const id = pathname.split('/')[4],
      records = loadRequests(),
      pending = records.find((x) => x.id === id && x.status === 'pending_approval');
    if (!pending || !pending.requestItem) return json(res, 404, { error: 'Pending request not found.' });
    const requester = loadUsers().find((x) => x.id === pending.requestedBy);
    if (!requester)
      return json(res, 409, {
        error: 'The original requester no longer exists. No request was started.',
        code: 'REQUESTER_MISSING',
      });
    const result = await submitRequest(req, pending.requestItem, requester, 'pending_request_approved', {
      ownerApproved: true,
      quotaOverride: true,
      ignoreRequestId: id,
      operationId: `owner-approval:${id}`,
    });
    if (result.accepted && !result.pendingApproval && result.requestId !== id)
      writeRequests(loadRequests().filter((x) => x.id !== id || x.status !== 'pending_approval'));
    audit(req, 'pending_request_approved', {
      requestId: id,
      title: pending.title,
      userId: requester.id,
      override: true,
    });
    return json(res, 200, result);
  }
  if (pathname === '/api/account/appearance' && req.method === 'PUT') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const body = await readBody(req),
      appearance = validateAppearance(body),
      users = loadUsers(),
      user = users.find((x) => x.id === s.user.id);
    user.preferences = { ...(user.preferences || {}), appearance };
    saveUsers(users);
    audit(req, 'account_appearance_updated', { userId: user.id });
    return json(res, 200, { ok: true, user: safeUser(user) });
  }
  if (pathname === '/api/account' && req.method === 'PUT') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const body = await readBody(req, 400 * 1024),
      users = loadUsers(),
      user = users.find((x) => x.id === s.user.id),
      preferences = body.preferences && typeof body.preferences === 'object' ? body.preferences : {};
    user.displayName = String(body.displayName ?? user.displayName).slice(0, 60);
    user.email = String(body.email ?? user.email ?? '').slice(0, 160);
    user.avatar = sanitizeAvatar(body.avatar, user.avatar || '');
    user.preferences = { ...(user.preferences || {}), notifications: preferences.notifications !== false };
    saveUsers(users);
    audit(req, 'account_updated', { userId: user.id });
    return json(res, 200, { user: safeUser(user) });
  }
  if ((pathname === '/api/account/password' || pathname === '/api/admin/password') && req.method === 'PUT') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const body = await readBody(req),
      users = loadUsers(),
      user = users.find((x) => x.id === s.user.id);
    if (!passwordValid(String(body.currentPassword || ''), user))
      return json(res, 403, { error: 'Current password is incorrect.' });
    if (String(body.newPassword || '').length < 10)
      return json(res, 400, { error: 'Use at least 10 characters.' });
    Object.assign(user, passwordHash(String(body.newPassword)));
    revokeSessions((session) => session.userId === user.id);
    saveUsers(users);
    if (user.role === 'owner') atomicWriteJson(ADMIN_FILE, { salt: user.salt, hash: user.hash });
    audit(req, 'password_changed', { userId: user.id });
    return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req, '', 0) });
  }
  if (pathname === '/api/quota' && req.method === 'GET') {
    const s = requireUser(req, res);
    if (!s) return;
    const quota = await quotaStatus(s.user);
    return json(res, 200, {
      policy: quota.policy,
      usage: quota.usage,
      pendingAllowanceRequest: publicAllowanceRequest(quota.pendingAllowanceRequest),
    });
  }
  if (pathname === '/api/allowance-requests' && req.method === 'POST') {
    const s = requireUser(req, res, true);
    if (!s) return;
    if (s.role === 'owner') return json(res, 400, { error: 'The owner account is quota-exempt.' });
    if (limited(req, 'allowance-request', 4, 60 * 60 * 1000))
      return json(res, 429, { error: 'Please wait before submitting another allowance request.' });
    const body = await readBody(req),
      requestedItems = Number(body.requestedItems),
      reason = String(body.reason || '')
        .trim()
        .slice(0, 240),
      requestId = body.requestId ? String(body.requestId) : null;
    if (!Number.isInteger(requestedItems) || requestedItems < 1 || requestedItems > 100)
      return json(res, 400, { error: 'Request from 1 to 100 extra items.' });
    if (reason.length < 3) return json(res, 400, { error: 'Add a short reason for the owner.' });
    if (
      requestId &&
      !loadRequests().some(
        (record) =>
          record.id === requestId && record.requestedBy === s.user.id && record.status === 'pending_approval',
      )
    )
      return json(res, 404, { error: 'The linked held request was not found.' });
    const current = await quotaStatus(s.user),
      windows = Object.entries(current.policy.windows)
        .filter(([, window]) => window.limit !== null)
        .map(([name]) => name),
      created = quotaStore.requestAllowance({
        userId: s.user.id,
        requestedItems,
        reason,
        requestId,
        windows,
      });
    if (created.created) {
      queueAllowanceMessages(created.request, 'submitted');
      audit(req, 'allowance_request_submitted', {
        allowanceRequestId: created.request.id,
        userId: s.user.id,
        requestedItems,
      });
    }
    return json(res, created.created ? 201 : 200, {
      ok: true,
      deduplicated: !created.created,
      allowanceRequest: publicAllowanceRequest(created.request),
    });
  }
  if (/^\/api\/admin\/users\/[^/]+\/password$/.test(pathname) && req.method === 'PUT') {
    if (!requireAdmin(req, res, true)) return;
    const body = await readBody(req);
    if (!body || Array.isArray(body) || typeof body.newPassword !== 'string')
      return json(res, 400, { error: 'Enter a new password.' });
    if (body.newPassword.length < 10 || body.newPassword.length > 256)
      return json(res, 400, { error: 'Use between 10 and 256 characters.' });
    const users = loadUsers(),
      target = users.find((user) => user.id === pathname.split('/')[4]);
    if (!target) return json(res, 404, { error: 'User not found.' });
    if (target.role !== 'user')
      return json(res, 400, { error: 'Only ordinary user passwords can be reset here.' });
    Object.assign(target, passwordHash(body.newPassword));
    for (const [key, session] of sessions) if (session.userId === target.id) sessions.delete(key);
    try {
      atomicWriteJson(SESSION_FILE, [...sessions]);
      saveUsers(users);
    } catch {
      return json(res, 503, { error: 'The password could not be saved. Please try again.' });
    }
    audit(req, 'user_password_reset', { userId: target.id });
    return json(res, 200, { ok: true });
  }
  const titleMatch = pathname.match(/^\/api\/titles\/(movie|series)\/(tmdb|tvdb|emby|arr)\/([^/]+)$/);
  if (titleMatch && req.method === 'GET') {
    const session = requireUser(req, res);
    if (!session) return;
    return json(res, 200, await titleDetails(titleMatch[1], titleMatch[2], titleMatch[3], session.user));
  }
  if (pathname === '/api/discover/category' && req.method === 'GET') {
    const s = requireUser(req, res);
    if (!s) return;
    return json(res, 200, await discoverCategory(s.user, query));
  }
  if (pathname === '/api/discover/options' && req.method === 'GET') {
    if (!requireUser(req, res)) return;
    return json(res, 200, await discoveryOptions(query));
  }
  if (pathname === '/api/discover' && req.method === 'GET') {
    const s = requireUser(req, res);
    if (!s) return;
    const refresh = query.refresh === '1';
    if (refresh && limited(req, 'discovery-refresh', 1, 60000))
      return json(res, 429, { error: 'Please wait a minute before refreshing Discover again.' });
    return json(res, 200, await discover(s.user, query, refresh));
  }
  if (pathname === '/api/search' && req.method === 'GET') {
    if (!requireUser(req, res)) return;
    const settings = catalogOptions(query),
      rows = query.q ? await search(query.q.trim().slice(0, 200), settings) : [],
      page = pageRows(rows, settings);
    return json(res, 200, { ...settings, ...page, results: page.items.map(mediaCard) });
  }
  if (pathname === '/api/library' && req.method === 'GET') {
    if (!requireUser(req, res)) return;
    return json(res, 200, await libraryCatalog(query));
  }
  if (/^\/api\/images\/emby\/[^/]+$/.test(pathname) && req.method === 'GET') {
    if (!requireUser(req, res)) return;
    return proxyEmbyImage(req, res, decodeURIComponent(pathname.split('/').pop()));
  }
  if (pathname === '/api/downloads' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, publicDownloads(await downloadSnapshot()));
  }
  if (pathname.startsWith('/api/downloads/') && req.method === 'POST') {
    const parts = pathname.split('/').filter(Boolean),
      s = requireAdmin(req, res, true);
    if (!s) return;
    if (parts[3] !== 'recheck')
      return json(res, 400, { error: 'This action requires a fresh confirmation.' });
    const result = await downloadAction(parts[2], parts[3]);
    audit(req, `download_${parts[3]}`, { id: parts[2], userId: s.user.id });
    return json(res, 200, result);
  }
  if (pathname === '/api/activity' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, await activity());
  }
  if (pathname === '/api/proposals' && req.method === 'POST') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const body = await readBody(req);
    if (body.downloadId) {
      if (s.role !== 'owner') return json(res, 403, { error: 'Owner access required.' });
      return json(res, 201, {
        proposal: await rejectionProposal(String(body.downloadId), s.user.id, body.action),
      });
    }
    return json(res, 201, { proposal: proposalFor(req, String(body.mediaRef || ''), s.user.id) });
  }
  if (/^\/api\/proposals\/[^/]+\/confirm$/.test(pathname) && req.method === 'POST') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const id = pathname.split('/')[3];
    return json(res, 201, await confirmProposal(req, id, s.user));
  }
  if (/^\/api\/proposals\/[^/]+\/cancel$/.test(pathname) && req.method === 'POST') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const id = pathname.split('/')[3],
      p = pendingActions.get(id);
    if (p && p.userId === s.user.id) {
      p.used = true;
      audit(req, 'proposal_cancelled', { title: p.item.title, userId: s.user.id });
    }
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/health' && req.method === 'GET') {
    const s = requireUser(req, res);
    if (!s) return;
    if (s.role === 'owner' && query.controls === '1') {
      return json(res, 200, await operationalHealth(downloadSnapshot()));
    }
    const full = await health(s.role === 'owner' && query.refresh === '1');
    if (s.role === 'owner') return json(res, 200, full);
    const needsAttention = Boolean(full.alerts.length || full.disk.low);
    return json(res, 200, {
      checkedAt: full.checkedAt,
      needsAttention,
      message: needsAttention ? USER_ATTENTION_MESSAGE : 'Everything is working normally.',
    });
  }
  if (pathname === '/api/integration' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, await integrationStatus());
  }
  if (/^\/api\/requests\/[^/]+$/.test(pathname) && req.method === 'DELETE') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const id = pathname.split('/').pop(),
      records = loadRequests(),
      target = records.find((x) => x.id === id);
    if (!target) return json(res, 404, { error: 'Request not found.' });
    if (s.role !== 'owner' && target.requestedBy !== s.user.id)
      return json(res, 403, { error: 'You can only manage your own requests.' });
    if (target.status !== 'pending_approval')
      return json(res, 409, { error: 'Only requests that are still waiting can be cancelled.' });
    if (
      quotaStore
        .admissionsFor(target.requestedBy)
        .some((row) => row.requestId === id && row.state !== 'released')
    )
      return json(res, 409, { error: 'This request is already being processed.' });
    writeRequests(records.filter((x) => x.id !== id));
    audit(req, 'pending_request_cancelled', { requestId: id, title: target.title, userId: s.user.id });
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/requests/preview' && req.method === 'POST') {
    const session = requireUser(req, res, true);
    if (!session) return;
    const body = await readBody(req);
    let mediaRef = String(body.mediaRef || ''),
      ref = mediaRefs.get(mediaRef);
    if (!ref || ref.expires < Date.now())
      return json(res, 400, { error: 'That result expired. Refresh the title.' });
    if (ref.ownerUserId && ref.ownerUserId !== session.user.id)
      return json(res, 403, { error: 'Open a collection preview from your own account.' });
    if (ref.submitting)
      return json(res, 409, { error: 'This collection request is already being processed.' });
    if (body.scope !== undefined && body.scope !== 'collection')
      return json(res, 400, { error: 'Choose movie only or collection.' });
    if (body.scope === 'collection') {
      if (ref.item.kind !== 'movie' || !ref.item.tmdbId)
        return json(res, 400, { error: 'Collections are available only for verified movies.' });
      mediaRef = crypto.randomBytes(18).toString('base64url');
      ref = {
        ownerUserId: session.user.id,
        item: { ...ref.item, collectionOnly: false, requestCollection: true },
        expires: Date.now() + 5 * 60 * 1000,
      };
      setBounded(mediaRefs, mediaRef, ref, MAP_LIMITS.mediaRefs);
    } else if (ref.item.collectionOnly)
      return json(res, 409, {
        error: 'This title is available. Choose its collection to request other missing movies.',
      });
    const plan = await episodeQuotaPlan(ref.item),
      previewId = crypto.randomBytes(18).toString('base64url');
    ref.preview = {
      id: previewId,
      userId: session.user.id,
      signature: quotaPlanSignature(plan),
      collectionId: plan.collectionId,
      expires: Date.now() + 5 * 60 * 1000,
    };
    return json(res, 200, {
      mediaRef,
      previewId,
      cost: plan.cost,
      allSeasons: ref.item.allSeasons === true,
      seasonNumber: ref.item.seasonNumber ?? null,
      ...(plan.items
        ? {
            collectionName: plan.collectionName,
            items: plan.items.map((row) => ({
              tmdbId: row.tmdbId,
              title: row.title,
              year: row.year,
              status: row.status,
            })),
          }
        : {}),
    });
  }
  if (pathname === '/api/requests') {
    const s = requireUser(req, res, req.method === 'POST');
    if (!s) return;
    if (req.method === 'POST') {
      const body = await readBody(req),
        mediaRef = String(body.mediaRef || ''),
        ref = mediaRefs.get(mediaRef);
      if (!ref || ref.expires < Date.now())
        return json(res, 400, { error: 'That search result expired. Search again.' });
      const operationId = String(
        body.idempotencyKey || req.headers['x-idempotency-key'] || `media-ref:${s.user.id}:${mediaRef}`,
      );
      if (ref.item.collectionOnly)
        return json(res, 409, { error: 'Choose a collection preview for this available movie.' });
      if (
        (ref.item.allSeasons === true || ref.item.requestCollection === true) &&
        (!ref.preview ||
          ref.preview.id !== body.previewId ||
          ref.preview.userId !== s.user.id ||
          ref.preview.expires < Date.now())
      )
        return json(res, 409, { error: 'Review the request scope and total before confirming.' });
      if (ref.item.requestCollection === true) {
        const result = await submitCollectionRequest(req, ref, s.user, operationId);
        return json(res, result.pendingApproval ? 202 : 201, result);
      }
      const result = await submitRequest(req, ref.item, s.user, 'request_submitted', {
        operationId,
        expectedScope: ref.item.allSeasons === true ? ref.preview.signature : null,
      });
      return json(res, result.pendingApproval ? 202 : 201, result);
    }
    const requests = await requestHistory(),
      visible = s.role === 'owner' ? requests : requests.filter((x) => x.requestedBy === s.user.id),
      quota = await quotaStatus(s.user, requests),
      active = visible.filter(
        (x) =>
          !['available', 'failed', 'error', 'stale', 'pending_approval'].includes(
            String(x.displayStatus || x.status),
          ),
      ).length;
    return json(res, 200, {
      requests: visible,
      summary: {
        total: visible.length,
        active,
        ready: visible.filter((x) => x.displayStatus === 'available').length,
        needsAttention: visible.filter((x) => x.displayStatus === 'failed').length,
        limit: quota.policy.active.limit,
        remaining: quota.usage.active.remaining,
        storagePaused: Boolean(
          runtimeSettings.pauseRequestsWhenStorageLow !== false && (await diskStatus()).low,
        ),
        quota: {
          policy: quota.policy,
          usage: quota.usage,
          pendingAllowanceRequest: publicAllowanceRequest(quota.pendingAllowanceRequest),
        },
      },
    });
  }
  if (pathname === '/api/notifications' && req.method === 'GET') {
    const s = requireUser(req, res);
    if (!s) return;
    const state = loadNotificationState(),
      items = notificationInbox(s.user.id, query.limit, state);
    return json(res, 200, {
      supported: true,
      notifications: items,
      unread: notificationUnread(state, s.user.id),
    });
  }
  if (pathname === '/api/notifications/read' && req.method === 'POST') {
    const s = requireUser(req, res, true);
    if (!s) return;
    const body = await readBody(req),
      ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []),
      all = body.all === true,
      state = loadNotificationState();
    for (const item of state.notifications || [])
      if (item.userId === s.user.id && (all || ids.has(String(item.id)))) item.read = true;
    saveNotificationState(state);
    return json(res, 200, { ok: true, unread: notificationUnread(state, s.user.id) });
  }
  if (pathname.startsWith('/api/')) return json(res, 405, { error: 'Method not allowed' });
  res.writeHead(404);
  res.end('Not found');
}
const { server, readBody, exactKeys, resolvePublicFile, resolveStaticFile } =
  require('./lib/http-server').createHttpServer({
    PUBLIC_ROOT,
    PASSKEY_BROWSER_BUNDLE,
    REQUEST_TIMEOUT_MS,
    USER_ATTENTION_MESSAGE,
    securityHeaders,
    sessionFor,
    json,
    route,
    webauthnConfig,
    httpsPasskeys,
    passkeyHost,
    isLoopbackHost,
    isTrustedPrivateHost,
  });
const passkeyRoute = require('./lib/passkey-routes').createPasskeyRoutes({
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
});
if (require.main === module) {
  if (fs.existsSync(QUOTA_FILE)) recoverAdmissions(quotaStore, loadRequests(), services);
  server.listen(PORT, LISTEN_HOST, () => {
    console.log(`Provisionarr listening on http://${LISTEN_HOST}:${PORT}`);
    const notify = () => {
      void checkNotifications();
      void checkAdminAlerts();
    };
    const first = setTimeout(notify, 30000);
    first.unref();
    const monitor = setInterval(notify, 5 * 60 * 1000);
    monitor.unref();
    const cleanup = setInterval(cleanupTransientState, 60 * 1000);
    cleanup.unref();
  });
}

module.exports = {
  parseMediaQuery,
  normalizeTitle,
  canonicalTitle,
  mediaMatchScore,
  rankMediaResults,
  seasonDetails,
  seasonList,
  search,
  sanitizeAvatar,
  resolvePublicFile,
  resolveStaticFile,
  upstreamTransport,
  checkNotifications,
  checkAdminAlerts,
  mediaIdentities,
  createOwnedMatcher,
  embyLibrary,
  discoveryCatalog,
};
