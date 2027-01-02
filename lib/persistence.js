'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const rows = (value) => Array.isArray(value) && value.every(object);

function unavailable(label) {
  return Object.assign(new Error('Cannot read valid ' + label + '. Check the data file before retrying.'), {
    code: 'DATA_UNAVAILABLE',
    statusCode: 503,
  });
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function jsonStore(file, label, validate, empty) {
  let seen = false;
  function read() {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!validate(value)) throw unavailable(label);
      seen = true;
      return value;
    } catch (error) {
      if (!seen && error.code === 'ENOENT' && !fs.lstatSync(file, { throwIfNoEntry: false })) return empty();
      throw unavailable(label);
    }
  }
  function write(value) {
    if (!validate(value)) throw unavailable(label);
    atomicWriteJson(file, value);
    seen = true;
  }
  return { read, write };
}

function retainHistory(items, limit = 500) {
  const terminal = (item) =>
    !item.reconciliationRequired &&
    item.status !== 'pending_approval' &&
    (item.completedAt || ['available', 'failed', 'error', 'stale'].includes(item.status));
  let discard = items.length - limit;
  if (discard <= 0) return items;
  const kept = [];
  for (let i = items.length - 1; i >= 0; i--) {
    if (discard > 0 && terminal(items[i])) discard--;
    else kept.push(items[i]);
  }
  return kept.reverse();
}

function createStores({ settings, users, requests }) {
  const userRows = (list) =>
    rows(list) && list.every((user) => user.id && typeof user.role === 'string' && user.role.length > 0);
  return {
    settings: jsonStore(settings, 'settings', object, () => null),
    users: jsonStore(users, 'users', userRows, () => []),
    requests: jsonStore(requests, 'requests', rows, () => []),
  };
}

function notificationStore(file) {
  const valid = (value) =>
    object(value) &&
    ['items', 'completedRequests', 'failureEmailBatches'].every(
      (key) => !(key in value) || object(value[key]),
    ) &&
    ['notifications', 'emailQueue'].every((key) => !(key in value) || rows(value[key]));
  return jsonStore(file, 'notifications', valid, () => ({}));
}

module.exports = { atomicWriteJson, createStores, retainHistory, notificationStore };
