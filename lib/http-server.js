'use strict';

const querystring = require('node:querystring');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
function createHttpServer({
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
}) {
  function readBody(req, maxBytes = 65536) {
    return new Promise((resolve, reject) => {
      let body = '',
        bytes = 0,
        settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      };
      const timer = setTimeout(() => {
        const error = new Error('Request body timed out');
        error.code = 'BODY_TIMEOUT';
        error.closeConnection = true;
        req.pause();
        finish(error);
      }, REQUEST_TIMEOUT_MS);
      req.on('data', (c) => {
        if (settled) return;
        bytes += c.length;
        if (bytes > maxBytes) {
          const error = new Error('Request body is too large');
          error.code = 'BODY_TOO_LARGE';
          error.closeConnection = true;
          req.pause();
          finish(error);
          return;
        }
        body += c;
      });
      req.on('end', () => {
        if (settled) return;
        try {
          finish(null, body ? JSON.parse(body) : {});
        } catch {
          finish(new Error('Invalid JSON'));
        }
      });
      req.on('error', (error) => finish(error));
    });
  }
  function exactKeys(body, allowed) {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => !allowed.has(key))
    )
      throw Object.assign(new Error('Catalog preview contains unsupported fields.'), {
        statusCode: 400,
        code: 'CATALOG_PREVIEW_INVALID',
      });
  }
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.webmanifest': 'application/manifest+json',
  };
  function routeError(req, res, error) {
    if (res.headersSent || res.writableEnded) return;
    if (error.code === 'DATA_UNAVAILABLE')
      return json(res, 503, { error: 'Saved data is unavailable.', code: error.code });
    const status =
        Number(error.statusCode) ||
        (error.code === 'BODY_TOO_LARGE' ? 413 : error.code === 'BODY_TIMEOUT' ? 408 : 400),
      s = errorSession(req),
      extra = error.closeConnection ? { connection: 'close' } : {};
    if (error.closeConnection) res.once('finish', () => req.destroy());
    json(
      res,
      status,
      {
        error: s && s.role !== 'owner' ? USER_ATTENTION_MESSAGE : error.message,
        ...(error.code ? { code: error.code } : {}),
      },
      extra,
    );
  }
  function resolvePublicFile(pathname) {
    const requested = pathname === '/' ? 'index.html' : String(pathname || '').replace(/^\/+/, ''),
      file = path.resolve(PUBLIC_ROOT, requested),
      relative = path.relative(PUBLIC_ROOT, file);
    return relative.startsWith('..') || path.isAbsolute(relative) ? null : file;
  }
  function resolveStaticFile(pathname) {
    return pathname === '/vendor/simplewebauthn-browser.js'
      ? PASSKEY_BROWSER_BUNDLE
      : resolvePublicFile(pathname);
  }
  function redirectPasskeyNavigation(req, res, pathname) {
    if (
      !httpsPasskeys ||
      req.headers.host === passkeyHost ||
      !['GET', 'HEAD'].includes(req.method) ||
      !['/', '/index.html'].includes(pathname)
    )
      return false;
    let hostname;
    try {
      hostname = new URL(`http://${req.headers.host}`).hostname.replace(/^\[|\]$/g, '');
    } catch {
      return false;
    }
    if (!net.isIP(hostname) || isLoopbackHost(hostname) || !isTrustedPrivateHost(hostname)) return false;
    // Omitting a fragment lets the browser carry its hash route across the redirect.
    res.writeHead(302, {
      ...securityHeaders,
      location: `${webauthnConfig.origin}${req.url}`,
      'cache-control': 'no-store',
    });
    res.end();
    return true;
  }
  const server = http.createServer((req, res) => {
    const [pathname, ...parts] = req.url.split('?');
    const parsed = { pathname, query: querystring.parse(parts.join('?')) };
    if (redirectPasskeyNavigation(req, res, parsed.pathname)) return;
    if (parsed.pathname.startsWith('/api/'))
      return route(req, res, parsed.pathname, parsed.query).catch((e) => routeError(req, res, e));
    const file = resolveStaticFile(parsed.pathname);
    if (!file) return json(res, 403, { error: 'Forbidden' });
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, securityHeaders);
        return res.end('Not found');
      }
      res.writeHead(200, {
        ...securityHeaders,
        'content-security-policy':
          "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        'cache-control': 'no-cache',
        'content-type': mime[path.extname(file)] || 'application/octet-stream',
      });
      res.end(data);
    });
  });
  server.headersTimeout = Math.min(REQUEST_TIMEOUT_MS, 10000);
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = 5000;

  function errorSession(req) {
    try {
      return sessionFor(req);
    } catch {
      return null;
    }
  }

  return { server, readBody, exactKeys, resolvePublicFile, resolveStaticFile };
}

module.exports = { createHttpServer };
