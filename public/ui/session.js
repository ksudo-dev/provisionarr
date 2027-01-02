let bootstrap = {
  authenticated: false,
  ownerAuthenticated: false,
  adminConfigured: false,
  passkeysEnabled: false,
  csrf: null,
  user: null,
  appName: 'Provisionarr',
  setupMode: '',
};
let activeItem = null;
let lastAlertIds = new Set();

let sessionRedirecting = false;
let passkeyLoginSequence = 0;
let passkeyOptionsTimer = null;
let passkeyOptionsAbort = null;

function cancelPasskeyLogin() {
  passkeyLoginSequence++;
  clearTimeout(passkeyOptionsTimer);
  passkeyOptionsAbort?.abort();
  passkeyOptionsAbort = null;
  globalThis.SimpleWebAuthnBrowser?.WebAuthnAbortService?.cancelCeremony();
}

function recoverExpiredSession() {
  if (sessionRedirecting) return;
  sessionRedirecting = true;
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const returnTo = safeReturnHash(location.hash) || safeReturnHash(params.get('returnTo'));
  bootstrap = { ...bootstrap, authenticated: false, ownerAuthenticated: false, csrf: null, user: null };
  activeItem = null;
  shelfCleanup();
  clearTimeout(routeTimer);
  $$('dialog[open]').forEach((dialog) => dialog.close());
  $('#page').textContent = 'Your session ended. Redirecting to sign in…';
  setNavVisibility();
  const loginHash = `#/account?${new URLSearchParams({ expired: '1', ...(returnTo ? { returnTo } : {}) })}`;
  // Reload discards pending renders and actions from the expired session.
  history.replaceState(null, '', loginHash);
  location.reload();
}

function ownerOnly(path) {
  if (bootstrap.ownerAuthenticated) return true;
  $('#page').innerHTML =
    `<section class="page-heading"><div><small>OWNER ACCESS</small><h1>Admin area</h1><p>${bootstrap.authenticated ? 'This area is reserved for the system administrator.' : 'Sign in with the administrator account to continue.'}</p></div></section>${bootstrap.authenticated ? '<section class="auth-card"><h2>System administrator access required</h2><p>Please contact your system administrator for help.</p></section>' : loginPanel('Sign in with your account to continue.')}`;
  if (!bootstrap.authenticated) bindLogin();
  return false;
}

async function loadBootstrap() {
  bootstrap = await api('/api/bootstrap');
  bootstrap.ownerAuthenticated = Boolean(bootstrap.authenticated && bootstrap.user?.role === 'owner');
  window.ProvisionarrAppearance?.syncUser(bootstrap.authenticated ? bootstrap.user : null, api);
  document.title = bootstrap.appName || 'Provisionarr';
  $('#brand-name').textContent = bootstrap.appName || 'Provisionarr';
  setNavVisibility();
  if (bootstrap.authenticated) refreshNotificationCount();
  return bootstrap;
}

let badgeRequest = 0;

async function refreshNotificationCount(unread) {
  const badge = $('#notification-count');
  const request = ++badgeRequest;
  if (!badge || !bootstrap.authenticated) return;
  try {
    const count = unread ?? (await api('/api/notifications?limit=1')).unread ?? 0;
    if (request !== badgeRequest || !bootstrap.authenticated) return;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count === 0;
  } catch {
    if (request === badgeRequest) badge.hidden = true;
  }
}

function loginPanel(message = 'Use the account created by the system administrator.') {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const passwordPage = params.get('method') === 'password' || !bootstrap.passkeysEnabled;
  const returnParams = new URLSearchParams(params);
  returnParams.delete('method');
  const passkeyHref = `#/account${returnParams.size ? `?${returnParams}` : ''}`;
  returnParams.set('method', 'password');
  const passwordHref = `#/account?${returnParams}`;
  const passkey = bootstrap.passkeysEnabled
    ? `<button class="request-button passkey-button" id="passkey-login" type="button" hidden disabled>Use a passkey</button><p class="passkey-support" id="passkey-login-support" role="status" hidden>Passkeys are not available in this browser. Use password login instead.</p>`
    : '';
  const password = `<form id="login-form" class="form-grid"><label>Username<input name="username" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button class="${bootstrap.passkeysEnabled ? 'secondary' : 'request-button'}" type="submit">Sign in</button></form>`;
  if (passwordPage)
    return `<section class="auth-card"><small>PRIVATE ACCESS</small><h2>Password login</h2><p>${esc(message)}</p>${passkey}${passkey ? '<div class="auth-divider"><span>or use your password</span></div>' : ''}${password}${passkey ? `<p><a href="${esc(passkeyHref)}">Back to passkey sign-in</a></p>` : ''}</section>`;
  return `<section class="auth-card"><small>PRIVATE ACCESS</small><h2>A new way to sign in</h2><p>We’re moving to passkeys, so you can sign in with your face, fingerprint, or device PIN. For your first visit, choose Password Login. After you sign in, we’ll help you set up a passkey.</p>${passkey}<p><a href="${esc(passwordHref)}">Click here for Password Login</a></p></section>`;
}

function passkeyBrowserSupported() {
  return Boolean(
    typeof PublicKeyCredential !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      navigator.credentials &&
      window.SimpleWebAuthnBrowser?.startAuthentication &&
      window.SimpleWebAuthnBrowser?.startRegistration,
  );
}

async function finishLogin({ offerSetup = false } = {}) {
  await loadBootstrap();
  cancelPasskeyLogin();
  const displayName = bootstrap.user?.displayName || bootstrap.user?.username || 'there',
    resume = safeReturnHash(new URLSearchParams(location.hash.split('?')[1] || '').get('returnTo')),
    landing = !resume || resume.split('?')[0] === '#/admin' ? '#/home' : resume,
    alreadyLanding = location.hash === landing;
  location.hash = landing;
  showToast(`Welcome, ${displayName}.`);
  if (alreadyLanding) route();
  loadHealth();
  if (offerSetup && bootstrap.passkeysEnabled) void offerPasskeySetup();
}

function bindLogin() {
  const form = $('#login-form');
  const passkeyButton = $('#passkey-login'),
    support = $('#passkey-login-support');
  if (!form && !passkeyButton) return;
  cancelPasskeyLogin();
  if (form)
    form.onsubmit = async (event) => {
      event.preventDefault();
      cancelPasskeyLogin();
      if (passkeyButton) passkeyButton.disabled = false;
      try {
        await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        await finishLogin({ offerSetup: true });
      } catch (error) {
        showToast(error.message);
      }
    };
  if (passkeyButton) {
    const supported = passkeyBrowserSupported();
    passkeyButton.hidden = !supported;
    if (support) support.hidden = supported;
    let prepared = null;
    const prepare = async () => {
      const sequence = passkeyLoginSequence,
        controller = new AbortController();
      passkeyOptionsAbort = controller;
      passkeyButton.disabled = true;
      try {
        const start = await api('/api/passkeys/authenticate/options', {
          method: 'POST',
          body: '{}',
          signal: controller.signal,
        });
        if (sequence !== passkeyLoginSequence || !passkeyButton.isConnected) return;
        prepared = start.options;
        passkeyButton.disabled = false;
        passkeyOptionsTimer = setTimeout(prepare, 240000);
      } catch {
        if (sequence !== passkeyLoginSequence || !passkeyButton.isConnected) return;
        if (support) {
          support.hidden = false;
          support.textContent = 'Passkey sign-in is unavailable right now. Try again or use password login.';
        }
        passkeyButton.disabled = false;
      } finally {
        if (passkeyOptionsAbort === controller) passkeyOptionsAbort = null;
      }
    };
    const signInWithPasskey = async () => {
      if (!prepared) {
        await prepare();
        return;
      }
      const attempt = ++passkeyLoginSequence;
      clearTimeout(passkeyOptionsTimer);
      passkeyButton.disabled = true;
      try {
        const response = await window.SimpleWebAuthnBrowser.startAuthentication({
          optionsJSON: prepared,
        });
        if (attempt !== passkeyLoginSequence || !passkeyButton.isConnected) return;
        await api('/api/passkeys/authenticate/verify', {
          method: 'POST',
          body: JSON.stringify({ response }),
        });
        await finishLogin();
      } catch (error) {
        if (error.name !== 'AbortError')
          showToast(
            error.name === 'NotAllowedError'
              ? 'Passkey sign-in was canceled. You can use your password instead.'
              : error.message,
          );
      } finally {
        if (attempt === passkeyLoginSequence && passkeyButton.isConnected) {
          prepared = null;
          void prepare();
        }
      }
    };
    passkeyButton.onclick = () => signInWithPasskey();
    if (supported) void prepare();
  }
}

async function offerPasskeySetup() {
  if (!bootstrap.authenticated) return;
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'passkey-setup-title');
  dialog.innerHTML = `<section class="confirm-card"><h2 id="passkey-setup-title">Set up a passkey</h2><p>Use your face, fingerprint, or device PIN to sign in next time. Your password will still work.</p><p id="passkey-setup-status" role="status"></p><div class="confirm-actions"><button class="request-button" id="passkey-setup-start" type="button" disabled>Set up passkey</button><button class="secondary" id="passkey-setup-later" type="button">Not now</button></div></section>`;
  document.body.append(dialog);
  const startButton = dialog.querySelector('#passkey-setup-start'),
    status = dialog.querySelector('#passkey-setup-status');
  let prepared = null,
    closed = false;
  const close = () => {
    closed = true;
    globalThis.SimpleWebAuthnBrowser?.WebAuthnAbortService?.cancelCeremony();
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.querySelector('#passkey-setup-later').onclick = close;
  const prepare = async (keepMessage = false) => {
    if (!passkeyBrowserSupported()) {
      status.textContent = 'Passkeys are not available in this browser. You can continue with your password.';
      return;
    }
    startButton.disabled = true;
    try {
      const options = await api('/api/passkeys/register/options', { method: 'POST', body: '{}' });
      if (closed) return;
      prepared = options;
      startButton.disabled = false;
      if (!keepMessage) status.textContent = '';
    } catch {
      if (closed) return;
      status.textContent = 'Passkey setup is unavailable right now. Try again or choose Not now.';
      startButton.disabled = false;
    }
  };
  startButton.onclick = async () => {
    if (!prepared) {
      await prepare();
      return;
    }
    startButton.disabled = true;
    try {
      const response = await window.SimpleWebAuthnBrowser.startRegistration({
        optionsJSON: prepared.options,
      });
      if (closed) return;
      await api('/api/passkeys/register/verify', {
        method: 'POST',
        body: JSON.stringify({ challengeId: prepared.challengeId, response, name: 'My passkey' }),
      });
      close();
      showToast('Passkey added.');
    } catch (error) {
      if (closed) return;
      status.textContent =
        error.name === 'NotAllowedError'
          ? 'Passkey setup was canceled. You can try again or choose Not now.'
          : 'Passkey setup did not finish. You can try again or choose Not now.';
      prepared = null;
      void prepare(true);
    }
  };
  dialog.showModal();
  void prepare();
}

function goSignIn(message) {
  const returnTo = safeReturnHash(location.hash);
  location.hash = returnTo ? `#/account?${new URLSearchParams({ returnTo })}` : '#/account';
  setTimeout(() => {
    showToast(message);
    const passkey = $('#passkey-login');
    (passkey && !passkey.hidden ? passkey : $('#login-form input'))?.focus();
  }, 50);
}

async function logout() {
  const buttons = $$('#sign-out, #logout');
  if (buttons.some((button) => button.disabled)) return;
  buttons.forEach((button) => (button.disabled = true));
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' });
  } catch (error) {
    if (error.status !== 401) showToast('Sign out failed. Check your connection and try again.');
    return;
  } finally {
    buttons.forEach((button) => (button.disabled = false));
  }
  const onAccount = location.hash.split('?')[0] === '#/account';
  cancelPasskeyLogin();
  bootstrap = { ...bootstrap, authenticated: false, ownerAuthenticated: false, csrf: null, user: null };
  history.replaceState(null, '', '#/account');
  if (!onAccount) {
    // Discard pending page requests that could render private content after sign-out.
    $('#page').textContent = '';
    location.reload();
    return;
  }
  await loadBootstrap();
  await route();
  showToast('Signed out.');
}

async function loadHealth() {
  if (!bootstrap.authenticated) return;
  try {
    const { alerts = [] } = await api('/api/health');
    const fresh = alerts.filter((alert) => !lastAlertIds.has(alert.id));
    if (fresh.length && 'Notification' in window && Notification.permission === 'granted')
      new Notification(`${bootstrap.appName} needs attention`, {
        body: bootstrap.ownerAuthenticated ? fresh[0].message : friendlyFailure(),
      });
    lastAlertIds = new Set(alerts.map((alert) => alert.id));
  } catch {
    // Keep the previous alert IDs until the next successful poll.
  }
}
