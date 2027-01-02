const { renderSettings, renderSetup, bindUserPasswordReset } = (() => {
  function setupPanel() {
    return `<section class="auth-card owner-setup"><small>ONE-TIME OWNER SETUP</small><h2>Choose your administrator password</h2><p>Enter the one-time setup token stored on this server, then choose your own password.</p><form id="setup-form" class="form-grid"><label>Setup token<input name="setupToken" required autocomplete="off"></label><label>Username<input name="username" value="owner" required autocomplete="username"></label><label>Display name<input name="displayName" value="System Administrator" required></label><label>Email (optional)<input name="email" type="email" autocomplete="email"></label><label>New password<input name="password" type="password" minlength="10" required autocomplete="new-password"></label><button class="request-button" type="submit">Create administrator account</button></form></section>`;
  }

  function settingToggle(name, label, checked) {
    return `<label class="toggle-row"><span>${esc(label)}</span><input type="checkbox" name="${esc(name)}" ${checked ? 'checked' : ''}></label>`;
  }

  function jumpToSettings(section) {
    const links = Array.from($$('.settings-nav a'));
    const active = links.find((link) => link.hash === '#/settings?section=' + section) || links[0];
    if (!active) return;
    for (const link of links) {
      if (link === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const name = active.hash.split('=')[1];
    const target = document.getElementById(name === 'general' ? name : name + '-settings');
    if (!target) return;
    const heading = target.querySelector('h2');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', behavior: 'instant' });
  }

  async function renderSettings(section = 'general', reuse = false) {
    if (!ownerOnly()) return;
    if (reuse && $('#settings-form')) return jumpToSettings(section);
    const isCurrent = beginView();
    try {
      const [{ settings, profiles, embyUsers = [] }, { users }] = await Promise.all([
        api('/api/admin/settings'),
        api('/api/admin/users'),
      ]);
      if (!isCurrent()) return;
      const embyOptions = (user) =>
        `<option value="">Use the shared library</option>${embyUsers.map((profile) => `<option value="${esc(profile.id)}" ${user.preferences?.embyUserId === profile.id ? 'selected' : ''}>${esc(profile.name)}</option>`).join('')}`;
      $('#page').innerHTML =
        `<section class="page-heading"><div><small>OWNER-ONLY</small><h1>Settings</h1><p>Control request limits, storage warnings, notifications, users, and account security.</p></div></section><div class="settings-layout"><nav class="settings-nav" aria-label="Settings sections"><a href="#/settings?section=general">General</a><a href="#/settings?section=appearance">Appearance</a><a href="#/settings?section=requests">Requests</a><a href="#/settings?section=notifications">Notifications</a><a href="#/settings?section=users">Users</a><a href="#/settings?section=security">Security</a></nav><div><form id="settings-form"><section class="settings-group" id="general"><h2>General</h2><p class="settings-copy">Provisionarr applies these choices through the connected ARR services.</p><div class="form-grid two"><label>Application name<input name="appName" value="${esc(settings.appName)}"></label><label>Discovery items per rail<input name="discoveryLimit" type="number" min="4" max="24" value="${esc(settings.discoveryLimit)}"></label><label>Storage warning (GB free)<input name="minFreeGb" type="number" value="${esc(settings.minFreeGb)}"></label><label>Storage warning (% free)<input name="minFreePercent" type="number" value="${esc(settings.minFreePercent)}"></label></div></section><section class="settings-group" id="requests-settings"><h2>Requests</h2><div class="form-grid two"><label>Movie quality profile<select name="movieQualityProfileId">${profiles.movies.map((p) => `<option value="${p.id}" ${Number(settings.movieQualityProfileId) === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label><label>TV quality profile<select name="tvQualityProfileId">${profiles.tv.map((p) => `<option value="${p.id}" ${Number(settings.tvQualityProfileId) === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></div>${settingToggle('autoSearch', 'Start searching after a request', settings.autoSearch)}${settingToggle('allowUserRefetch', 'Allow users to retry ordinary failed requests', settings.allowUserRefetch)}</section><section class="settings-group" id="notifications-settings"><h2>Email notifications</h2><p class="settings-copy">Save settings before sending a test. For Gmail, use smtp.gmail.com, port 465, implicit TLS, your full Gmail address, and a Google app password. Provisionarr stores the password on this server and never returns it to the browser.</p><div class="form-grid two"><label>SMTP host<input name="smtpHost" value="${esc(settings.smtpHost || '')}" placeholder="smtp.example.com"></label><label>Port<input name="smtpPort" type="number" value="${esc(settings.smtpPort || 587)}"></label><label>Username<input name="smtpUser" value="${esc(settings.smtpUser || '')}" autocomplete="off"></label><label>Password<input name="smtpPass" type="password" placeholder="${settings.smtpPasswordSet ? 'Saved; leave blank to keep' : 'SMTP password'}" autocomplete="new-password"></label><label>From address<input name="smtpFrom" value="${esc(settings.smtpFrom || '')}" placeholder="Provisionarr &lt;arr@example.com&gt;"></label></div>${settingToggle('smtpSecure', 'Use implicit TLS', settings.smtpSecure)}${settingToggle('notificationsEnabled', 'Enable notifications', settings.notificationsEnabled)}${settingToggle('notifyAvailable', 'When a request is ready', settings.notifyAvailable)}${settingToggle('notifyFailed', 'When a request needs attention', settings.notifyFailed)}${settingToggle('notifyDiskLow', 'When storage is low', settings.notifyDiskLow)}<button type="button" class="secondary" id="test-email">Send test email</button></section><button class="request-button save-settings" type="submit">Save settings</button></form><section class="settings-group" id="users-settings"><h2>Users</h2><p class="settings-copy">Each person has a separate account and request history. Link an Emby profile to use that person's watch history for recommendations.</p><div id="user-list" class="request-list">${users.map((user) => `<article class="request-row user-admin-row"><div class="user-identity"><strong>${esc(user.displayName)}</strong><span>@${esc(user.username)}${user.email ? ` · ${esc(user.email)}` : ''}</span></div><label class="emby-link">Emby recommendation profile<select data-emby-user="${esc(user.id)}">${embyOptions(user)}</select></label><div class="user-actions"><button class="text-button" data-save-emby-user="${esc(user.id)}" type="button">Save profile</button>${user.role === 'user' ? `<button class="text-button" data-reset-user="${esc(user.id)}" type="button">Reset password</button>` : ''}${user.role !== 'owner' ? `<button class="text-button danger" data-delete-user="${esc(user.id)}" type="button">Remove</button>` : '<b class="request-status">ADMIN</b>'}</div></article>`).join('')}</div><form id="user-form" class="form-grid two compact"><label>Username<input name="username" required></label><label>Display name<input name="displayName" required></label><label>Email<input name="email" type="email"></label><label>Temporary password<input name="password" type="password" minlength="10" required></label><button class="secondary" type="submit">Add user</button></form></section><section class="settings-group" id="security-settings"><h2>Security</h2><p class="settings-copy">Changing the administrator password signs out every active session for that account.</p><form id="password-form" class="form-grid two"><label>Current password<input name="currentPassword" type="password" required autocomplete="current-password"></label><label>New password<input name="newPassword" type="password" minlength="10" required autocomplete="new-password"></label><button class="secondary" type="submit">Change password</button></form></section></div></div>`;
      $('#requests-settings .form-grid').insertAdjacentHTML(
        'beforeend',
        `<label>Active requests per user<input name="userActiveRequestLimit" type="number" min="1" max="20" value="${esc(settings.userActiveRequestLimit || 3)}"></label>`,
      );
      $('#requests-settings').insertAdjacentHTML(
        'beforeend',
        `${settingToggle('userAutoApprove', 'Automatically approve requests within each user allotment', settings.userAutoApprove)}${settingToggle('pauseRequestsWhenStorageLow', 'Pause user requests when storage is low', settings.pauseRequestsWhenStorageLow)}`,
      );
      window.ProvisionarrAppearance?.mountSettings?.();
      $('#requests-settings').insertAdjacentHTML(
        'beforeend',
        window.ProvisionarrRequestPolicy?.settingsMarkup(settings) || '',
      );
      $$('.user-admin-row').forEach((row, index) =>
        row.insertAdjacentHTML(
          'beforeend',
          window.ProvisionarrRequestPolicy?.userOverridesMarkup([users[index]]) || '',
        ),
      );
      const form = $('#settings-form');
      const refreshUsers = () => {
        if (form.isConnected && location.hash.split('?')[0] === '#/settings') return renderSettings('users');
      };
      window.ProvisionarrRequestPolicy?.bindUserQuotaOverrides({
        container: $('#users-settings'),
        api,
        showToast,
        onChanged: refreshUsers,
      });
      $('#users-settings h2').insertAdjacentHTML('afterend', passkeyPanel());
      bindPasskeys();
      bindSettings(settings, users, refreshUsers);
      $$('.settings-nav a').forEach(
        (link) =>
          (link.onclick = (event) => {
            if (
              link.hash !== location.hash ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            jumpToSettings(link.hash.split('=')[1]);
          }),
      );
      jumpToSettings(section);
    } catch (error) {
      if (isCurrent()) $('#page').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  function bindUserPasswordReset(users) {
    $$('[data-reset-user]').forEach(
      (button) =>
        (button.onclick = () => {
          const user = users.find((row) => row.id === button.dataset.resetUser && row.role === 'user');
          if (!user) return;
          const dialog = document.createElement('dialog');
          dialog.setAttribute('aria-labelledby', 'reset-password-title');
          dialog.setAttribute('aria-describedby', 'reset-password-note');
          dialog.innerHTML = `<form class="confirm-card" id="reset-user-password-form"><h2 id="reset-password-title">Reset password</h2><p id="reset-password-user"></p><p id="reset-password-note">This signs this user out on every device. Give them the new password so they can sign in again.</p><div class="form-grid"><label>New password<input name="newPassword" type="password" minlength="10" maxlength="256" autocomplete="new-password" required></label><label>Repeat new password<input name="confirmPassword" type="password" minlength="10" maxlength="256" autocomplete="new-password" required></label></div><p id="reset-password-error" role="alert"></p><div class="confirm-actions"><button class="request-button" type="submit">Reset password</button><button class="secondary" type="button" data-cancel-reset>Cancel</button></div></form>`;
          document.body.append(dialog);
          dialog.querySelector('#reset-password-user').textContent =
            `For ${user.displayName} (@${user.username})`;
          const form = dialog.querySelector('form'),
            submit = form.querySelector('[type="submit"]'),
            errorBox = dialog.querySelector('#reset-password-error');
          dialog.querySelector('[data-cancel-reset]').onclick = () => dialog.close();
          dialog.addEventListener(
            'close',
            () => {
              form.reset();
              dialog.remove();
              if (button.isConnected) button.focus();
            },
            { once: true },
          );
          form.onsubmit = async (event) => {
            event.preventDefault();
            if (submit.disabled) return;
            errorBox.textContent = '';
            if (form.elements.newPassword.value !== form.elements.confirmPassword.value) {
              errorBox.textContent = 'The passwords do not match. Try again.';
              form.elements.confirmPassword.focus();
              return;
            }
            submit.disabled = true;
            try {
              await api(`/api/admin/users/${encodeURIComponent(user.id)}/password`, {
                method: 'PUT',
                body: JSON.stringify({ newPassword: form.elements.newPassword.value }),
              });
              if (dialog.open) dialog.close();
              showToast(`Password reset for ${user.displayName}.`);
            } catch (error) {
              errorBox.textContent = error.message;
            } finally {
              form.reset();
              submit.disabled = false;
            }
          };
          dialog.showModal();
          form.elements.newPassword.focus();
        }),
    );
  }

  function bindSettings(settings, users, refreshUsers) {
    bindUserPasswordReset(users);
    $('#settings-form').onsubmit = async (event) => {
      event.preventDefault();
      const form = event.currentTarget,
        data = Object.fromEntries(new FormData(form));
      [
        'autoSearch',
        'allowUserRefetch',
        'userAutoApprove',
        'pauseRequestsWhenStorageLow',
        'smtpSecure',
        'notificationsEnabled',
        'notifyAvailable',
        'notifyFailed',
        'notifyDiskLow',
      ].forEach((name) => (data[name] = form.elements[name].checked));
      [
        'minFreeGb',
        'minFreePercent',
        'userActiveRequestLimit',
        'discoveryLimit',
        'movieQualityProfileId',
        'tvQualityProfileId',
        'smtpPort',
      ].forEach((name) => (data[name] = Number(data[name])));
      window.ProvisionarrRequestPolicy?.addSettingsToPayload(form, data);
      try {
        await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(data) });
        await loadBootstrap();
        showToast('Settings saved.');
      } catch (error) {
        showToast(error.message);
      }
    };
    $('#user-form').onsubmit = async (event) => {
      event.preventDefault();
      try {
        await api('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
        });
        showToast('User created.');
        refreshUsers();
      } catch (error) {
        showToast(error.message);
      }
    };
    $('#test-email').onclick = async () => {
      try {
        const result = await api('/api/admin/notifications/test', { method: 'POST', body: '{}' });
        showToast(result.message);
      } catch (error) {
        showToast(error.message);
      }
    };
    $$('[data-save-emby-user]').forEach(
      (button) =>
        (button.onclick = async () => {
          const id = button.dataset.saveEmbyUser,
            select = document.querySelector(`[data-emby-user="${CSS.escape(id)}"]`);
          button.disabled = true;
          try {
            await api(`/api/admin/users/${encodeURIComponent(id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ embyUserId: select.value }),
            });
            showToast(
              select.value ? 'Recommendation profile linked.' : 'Using shared-library recommendations.',
            );
            refreshUsers();
          } catch (error) {
            button.disabled = false;
            showToast(error.message);
          }
        }),
    );
    $$('[data-delete-user]').forEach(
      (button) =>
        (button.onclick = async () => {
          if (!confirm('Remove this user and end their sessions?')) return;
          try {
            await api(`/api/admin/users/${encodeURIComponent(button.dataset.deleteUser)}`, {
              method: 'DELETE',
              body: '{}',
            });
            refreshUsers();
          } catch (error) {
            showToast(error.message);
          }
        }),
    );
    $('#password-form').onsubmit = async (event) => {
      event.preventDefault();
      try {
        await api('/api/account/password', {
          method: 'PUT',
          body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
        });
        bootstrap = { ...bootstrap, authenticated: false, ownerAuthenticated: false, csrf: null, user: null };
        setNavVisibility();
        showToast('Password changed. Sign in again.');
        location.hash = '#/account';
      } catch (error) {
        showToast(error.message);
      }
    };
  }

  async function renderSetup() {
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>SECURE FIRST RUN</small><h1>Set up Provisionarr</h1><p>Create the system administrator account before inviting anyone else.</p></div></section>${setupPanel()}`;
    $('#setup-form').onsubmit = async (event) => {
      event.preventDefault();
      try {
        await api('/api/admin/setup', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
        });
        await loadBootstrap();
        showToast('Administrator account created.');
        location.hash = '#/admin';
      } catch (error) {
        showToast(error.message);
      }
    };
  }

  return { renderSettings, renderSetup, bindUserPasswordReset };
})();
