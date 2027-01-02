'use strict';

const { statfs } = require('node:fs/promises');

async function diskStatus(path, settings, inspect = statfs) {
  try {
    const { blocks, bsize, bfree, bavail } = await inspect(path);
    const total = blocks * bsize,
      used = (blocks - bfree) * bsize,
      free = bavail * bsize;
    if (![total, used, free].every(Number.isFinite) || total <= 0 || used + free <= 0)
      throw new Error('No disk statistics');
    // POSIX df rounds usage up and excludes blocks reserved for root.
    const freePercent = 100 - Math.ceil((100 * used) / (used + free));
    const freeGb = free / 1073741824;
    return {
      path,
      total,
      used,
      free,
      freeGb: +freeGb.toFixed(1),
      freePercent,
      low: freeGb < settings.minFreeGb || freePercent < settings.minFreePercent,
    };
  } catch {
    return { path, low: true, error: 'Media disk is not mounted or cannot be read.' };
  }
}

module.exports = { diskStatus };
