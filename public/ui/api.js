async function api(path, options = {}) {
  const headers = {
    ...(options.body ? { 'content-type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  if (options.method && options.method !== 'GET' && bootstrap.csrf) headers['x-csrf-token'] = bootstrap.csrf;
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/auth/login' && path !== '/api/passkeys/authenticate/verify')
      recoverExpiredSession();
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = data.code || '';
    error.retryAfter = Number(response.headers.get('retry-after')) || 0;
    throw error;
  }
  return data;
}
