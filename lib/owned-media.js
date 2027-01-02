function mediaKind(item, service) {
  return service?.type === 'series' || item?.kind === 'series' || item?.serviceId === 'sonarr'
    ? 'series'
    : 'movie';
}

function mediaIdentities(item, service) {
  const kind = mediaKind(item, service),
    identities = new Set();
  for (const provider of ['tmdb', 'tvdb', 'tvmaze', 'imdb']) {
    const value = String(item?.[`${provider}Id`] ?? '')
      .trim()
      .toLowerCase();
    if (provider === 'imdb' ? /^tt\d+$/.test(value) : /^[1-9]\d*$/.test(value))
      identities.add(`${kind}:${provider}:${value}`);
  }
  return identities;
}

function titleYearKey(item, service) {
  const year = Number(item?.year),
    title = String(item?.title || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  return title && Number.isInteger(year) && year >= 1800 && year <= 2200
    ? `${mediaKind(item, service)}:${year}:${title}`
    : null;
}

function conflictingIdentity(left, right) {
  for (const identity of left) {
    const namespace = identity.slice(0, identity.lastIndexOf(':') + 1);
    if ([...right].some((other) => other.startsWith(namespace) && other !== identity)) return true;
  }
  return false;
}

function createOwnedMatcher(items = [], extraIdentities = []) {
  const identities = new Set(extraIdentities),
    titles = new Map();
  for (const item of items) {
    const known = mediaIdentities(item);
    for (const identity of known) identities.add(identity);
    const key = titleYearKey(item);
    if (key) {
      if (!titles.has(key)) titles.set(key, []);
      titles.get(key).push(known);
    }
  }
  return (item, service) => {
    const known = mediaIdentities(item, service);
    if (item?.identity && identities.has(item.identity)) return true;
    if ([...known].some((identity) => identities.has(identity))) return true;
    const matches = titles.get(titleYearKey(item, service)) || [];
    return matches.some((other) => !conflictingIdentity(known, other));
  };
}

module.exports = { mediaIdentities, createOwnedMatcher };
