'use strict';

const http = require('node:http');
const https = require('node:https');
const url = require('node:url');
const { orchestrationTarget } = require('./arr-connections');
function createUpstream({
  ALLOW_INSECURE_UPSTREAMS,
  MAX_UPSTREAM_BYTES,
  isTrustedPrivateHost,
  EMBY_URL,
  EMBY_API_KEY,
}) {
  function collectUpstream(r, label) {
    return new Promise((resolve, reject) => {
      let data = '',
        bytes = 0,
        done = false;
      const fail = (error) => {
        if (done) return;
        done = true;
        reject(error);
      };
      r.setEncoding('utf8');
      r.on('data', (chunk) => {
        if (done) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_UPSTREAM_BYTES) {
          const error = new Error(`${label} response exceeded the configured limit.`);
          r.destroy(error);
          return fail(error);
        }
        data += chunk;
      });
      r.on('end', () => {
        if (done) return;
        done = true;
        resolve(data);
      });
      r.on('error', fail);
    });
  }
  function collectUpstreamBuffer(r, label, maxBytes = 5 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let bytes = 0,
        done = false;
      const fail = (error) => {
        if (done) return;
        done = true;
        reject(error);
      };
      r.on('data', (chunk) => {
        if (done) return;
        bytes += chunk.length;
        if (bytes > maxBytes) {
          const error = new Error(`${label} response exceeded the configured limit.`);
          r.destroy(error);
          return fail(error);
        }
        chunks.push(chunk);
      });
      r.on('end', () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks));
      });
      r.on('error', fail);
    });
  }
  function upstreamTransport(target, label) {
    if (target.protocol === 'https:') return https;
    if (target.protocol === 'http:' && (ALLOW_INSECURE_UPSTREAMS || isTrustedPrivateHost(target.hostname)))
      return http;
    if (target.protocol === 'http:')
      throw new Error(`${label} uses plaintext HTTP on a public address. Use HTTPS for public upstreams.`);
    throw new Error(`${label} URL must use HTTP or HTTPS.`);
  }
  const schedule = require('./work-queue').limitConcurrency(12);
  function api(...args) {
    return schedule(() => arrRequest(...args));
  }
  function arrRequest(service, endpoint, method = 'GET', body, timeoutMs = 7000, signal) {
    return new Promise((resolve, reject) => {
      const target = orchestrationTarget(service.url, endpoint);
      const req = upstreamTransport(target, service.label).request(
        target,
        {
          method,
          timeout: timeoutMs,
          signal,
          headers: { 'X-Api-Key': service.key, 'content-type': 'application/json' },
        },
        (r) => {
          collectUpstream(r, service.label).then((data) => {
            let parsed = {};
            try {
              parsed = data ? JSON.parse(data) : {};
            } catch {}
            resolve({ status: r.statusCode || 0, data: parsed });
          }, reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('Timed out')));
      req.on('error', reject);
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  }
  function embyApi(endpoint) {
    return schedule(() => embyRequest(endpoint));
  }
  function embyRequest(endpoint) {
    return new Promise((resolve, reject) => {
      if (!EMBY_URL || !EMBY_API_KEY) return resolve({ status: 0, data: {} });
      const target = new url.URL(endpoint, EMBY_URL);
      const req = upstreamTransport(target, 'Emby').request(
        target,
        {
          method: 'GET',
          timeout: 7000,
          headers: { 'X-Emby-Token': EMBY_API_KEY, accept: 'application/json' },
        },
        (r) => {
          collectUpstream(r, 'Emby').then((data) => {
            let parsed = {};
            try {
              parsed = data ? JSON.parse(data) : {};
            } catch {}
            resolve({ status: r.statusCode || 0, data: parsed });
          }, reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('Emby timed out')));
      req.on('error', reject);
      req.end();
    });
  }

  return { collectUpstream, collectUpstreamBuffer, upstreamTransport, api, embyApi };
}

module.exports = { createUpstream };
