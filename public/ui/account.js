const { passkeyPanel, bindPasskeys, renderAccount, profileImage } = (() => {
  function accountForm() {
    const user = bootstrap.user || {};
    const initials = (user.displayName || user.username || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase();
    return `<section class="auth-card account-card"><small>YOUR ACCOUNT</small><h2>${esc(user.displayName || user.username || 'Account')}</h2><p>Your requests and notification preferences are separate from other users.</p><form id="account-form" class="form-grid"><div class="avatar-editor"><div id="avatar-preview" class="avatar-preview">${user.avatar ? `<img src="${esc(user.avatar)}" alt="Current profile picture">` : `<span aria-hidden="true">${esc(initials)}</span>`}</div><div><label class="secondary avatar-upload" for="avatar-input">Choose profile picture</label><input id="avatar-input" type="file" accept="image/png,image/jpeg,image/webp" hidden><button id="avatar-remove" class="text-button" type="button" ${user.avatar ? '' : 'hidden'}>Remove picture</button><p>JPEG, PNG, or WebP. Provisionarr crops and stores a small copy.</p></div></div><label>Display name<input name="displayName" value="${esc(user.displayName || '')}" required></label><label>Email for notifications<input name="email" type="email" value="${esc(user.email || '')}" placeholder="you@example.com"></label><label class="toggle-row"><span>Email me about request updates</span><input type="checkbox" name="notifications" ${user.preferences?.notifications !== false ? 'checked' : ''}></label><button class="request-button" type="submit">Save account</button></form><div class="compact account-actions"><button class="secondary" id="logout" type="button">Sign out</button>${bootstrap.ownerAuthenticated ? '<a class="secondary" href="#/admin">Open Admin</a>' : ''}</div></section>`;
  }

  function passkeyPanel() {
    if (!bootstrap.passkeysEnabled) return '';
    return `<section class="auth-card passkey-card" aria-labelledby="passkey-heading"><h2 id="passkey-heading">Passkeys</h2><p>Manage passkeys for <strong>${esc(bootstrap.user.username)}</strong>. Confirm on your device when prompted.</p><form id="passkey-add-form" class="form-grid passkey-add"><label>Passkey name<input name="name" maxlength="40" value="My passkey" required autocomplete="off"></label><button class="request-button" type="submit">Add passkey</button><p class="passkey-support" id="passkey-add-support" hidden>Adding a passkey is not available in this browser. You can still rename or remove existing passkeys.</p></form><div id="passkey-list" class="passkey-list" aria-live="polite"><div class="empty">Loading passkeys…</div></div></section>`;
  }

  function passkeyRows(items) {
    if (!items.length)
      return '<div class="empty"><strong>No passkeys yet.</strong><span>Add one without removing password sign-in.</span></div>';
    return items
      .map((item) => {
        const kind =
            item.backedUp || item.deviceType === 'multiDevice'
              ? 'Synced passkey'
              : 'Device-bound passkey or security key',
          last = item.lastUsedAt ? `Last used ${new Date(item.lastUsedAt).toLocaleString()}` : 'Not used yet';
        return `<article class="passkey-row"><div><strong>${esc(item.name)}</strong><span>${esc(kind)} · Added ${new Date(item.createdAt).toLocaleDateString()} · ${esc(last)}</span></div><form class="passkey-name-form" data-passkey-name-form="${esc(item.recordId)}"><label class="sr-only" for="passkey-name-${esc(item.recordId)}">Rename ${esc(item.name)}</label><input id="passkey-name-${esc(item.recordId)}" name="name" value="${esc(item.name)}" maxlength="40" required><button class="secondary" type="submit">Save name</button></form><button class="text-button danger" data-passkey-remove="${esc(item.recordId)}" type="button">Remove</button><form class="form-grid passkey-remove-form" data-passkey-remove-form="${esc(item.recordId)}" hidden><p>Passwords remain available, so removing the last passkey will not lock you out.</p><label>Current password<input name="currentPassword" type="password" required autocomplete="current-password"></label><div class="compact"><button class="secondary danger" type="submit">Confirm removal</button><button class="text-button" data-passkey-remove-cancel type="button">Cancel</button></div></form></article>`;
      })
      .join('');
  }

  async function refreshPasskeys() {
    const list = $('#passkey-list');
    if (!list) return;
    try {
      const data = await api('/api/passkeys');
      if (!list.isConnected) return;
      list.innerHTML = passkeyRows(data.passkeys || []);
      $$('[data-passkey-name-form]').forEach(
        (form) =>
          (form.onsubmit = async (event) => {
            event.preventDefault();
            const recordId = form.dataset.passkeyNameForm;
            try {
              await api(`/api/passkeys/${encodeURIComponent(recordId)}`, {
                method: 'PATCH',
                body: JSON.stringify(Object.fromEntries(new FormData(form))),
              });
              showToast('Passkey name saved.');
              await refreshPasskeys();
            } catch (error) {
              showToast(error.message);
            }
          }),
      );
      $$('[data-passkey-remove]').forEach(
        (button) =>
          (button.onclick = () => {
            const form = $(`[data-passkey-remove-form="${button.dataset.passkeyRemove}"]`);
            form.hidden = false;
            form.querySelector('input')?.focus();
          }),
      );
      $$('[data-passkey-remove-form]').forEach((form) => {
        form.onsubmit = async (event) => {
          event.preventDefault();
          const recordId = form.dataset.passkeyRemoveForm;
          try {
            await api(`/api/passkeys/${encodeURIComponent(recordId)}`, {
              method: 'DELETE',
              body: JSON.stringify(Object.fromEntries(new FormData(form))),
            });
            showToast('Passkey removed.');
            await refreshPasskeys();
          } catch (error) {
            showToast(error.message);
          }
        };
        form.querySelector('[data-passkey-remove-cancel]').onclick = () => {
          form.hidden = true;
          form.reset();
        };
      });
    } catch (error) {
      list.innerHTML = errorPanel(error.message, '#/account');
      bindRetry();
    }
  }

  function bindPasskeys() {
    const form = $('#passkey-add-form');
    if (!form) return;
    const supported = passkeyBrowserSupported(),
      support = $('#passkey-add-support'),
      button = form.querySelector('button[type="submit"]');
    button.disabled = !supported;
    if (support) support.hidden = supported;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      const values = Object.fromEntries(new FormData(form));
      try {
        const start = await api('/api/passkeys/register/options', { method: 'POST', body: '{}' }),
          response = await window.SimpleWebAuthnBrowser.startRegistration({ optionsJSON: start.options });
        await api('/api/passkeys/register/verify', {
          method: 'POST',
          body: JSON.stringify({ challengeId: start.challengeId, response, name: values.name }),
        });
        showToast('Passkey added.');
        await refreshPasskeys();
      } catch (error) {
        showToast(
          error.name === 'NotAllowedError' ? 'Passkey setup was canceled. Nothing was added.' : error.message,
        );
      } finally {
        button.disabled = !supported;
      }
    };
    refreshPasskeys();
  }

  function profileImage(file) {
    return new Promise((resolve, reject) => {
      if (!file?.type?.match(/^image\/(png|jpeg|webp)$/))
        return reject(new Error('Choose a JPEG, PNG, or WebP image.'));
      if (file.size > 8 * 1024 * 1024) return reject(new Error('Choose an image smaller than 8 MB.'));
      const image = new Image(),
        reader = new FileReader();
      image.onload = () => {
        try {
          const size = 256,
            side = Math.min(image.naturalWidth, image.naturalHeight),
            x = (image.naturalWidth - side) / 2,
            y = (image.naturalHeight - side) / 2,
            canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          canvas.getContext('2d').drawImage(image, x, y, side, side, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        } catch (error) {
          reject(error);
        }
      };
      const unreadable = () => reject(new Error('That image could not be read.'));
      image.onerror = reader.onerror = reader.onabort = unreadable;
      reader.onload = () => {
        image.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderAccount() {
    if (!bootstrap.authenticated) {
      const expired = new URLSearchParams(location.hash.split('?')[1] || '').get('expired') === '1';
      $('#page').innerHTML =
        `<section class="page-heading"><div><small>PRIVATE ACCESS</small><h1>Account</h1><p>Sign in to request media and keep your own request history.</p></div></section>${loginPanel(expired ? 'Your session ended. Sign in again to continue.' : undefined)}`;
      bindLogin();
      return;
    }
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>ACCOUNT</small><h1>Your account</h1><p>Manage your name, email, and notifications.</p></div></section>${accountForm()}${bootstrap.ownerAuthenticated ? '' : passkeyPanel()}`;
    let avatar = bootstrap.user.avatar || '';
    const initials = (bootstrap.user.displayName || bootstrap.user.username || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase();
    const preview = $('#avatar-preview'),
      remove = $('#avatar-remove');
    $('#avatar-input').onchange = async (event) => {
      try {
        avatar = await profileImage(event.target.files[0]);
        preview.innerHTML = `<img src="${avatar}" alt="New profile picture preview">`;
        remove.hidden = false;
      } catch (error) {
        event.target.value = '';
        showToast(error.message);
      }
    };
    remove.onclick = () => {
      avatar = '';
      remove.hidden = true;
      preview.innerHTML = `<span aria-hidden="true">${esc(initials)}</span>`;
      $('#avatar-input').value = '';
    };
    $('#account-form').onsubmit = async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = Object.fromEntries(new FormData(form));
      values.avatar = avatar;
      values.preferences = { notifications: form.elements.notifications.checked };
      try {
        const result = await api('/api/account', { method: 'PUT', body: JSON.stringify(values) });
        bootstrap.user = result.user;
        form.closest('.account-card').querySelector('h2').textContent = result.user.displayName;
        showToast('Account saved.');
      } catch (error) {
        showToast(error.message);
      }
    };
    $('#logout').onclick = logout;
    window.ProvisionarrAppearance?.mountAccount($('#page'));
    if (new URLSearchParams(location.hash.split('?')[1] || '').get('appearance') === '1')
      requestAnimationFrame(() => $('#account-appearance-settings')?.scrollIntoView({ block: 'start' }));
    bindPasskeys();
  }

  return { passkeyPanel, bindPasskeys, renderAccount, profileImage };
})();
