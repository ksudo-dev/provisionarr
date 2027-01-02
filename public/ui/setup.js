const { renderGuidedSetup, saveGuidedSetupMode } = (() => {
  let guidedSetupState = { step: 1, values: {}, inventory: null };

  const guidedSetupCompletionKey = 'provisionarr-guided-setup-complete';

  const orchestrationLabels = {
    renameFiles: 'Rename media files consistently',
    replaceIllegalCharacters: 'Replace characters that storage systems reject',
    importExtraFiles: 'Import approved companion files',
    completedDownloadHandling: 'Import downloads when they finish',
    removeCompletedDownloads: 'Remove completed jobs from the download client',
  };

  function orchestrationToggle(service, group, setting, checked) {
    const id = `orchestration-${service}-${group}-${setting}`;
    return `<label class="orchestration-toggle" for="${id}"><span><strong>${esc(orchestrationLabels[setting])}</strong><small>${esc(setting === 'importExtraFiles' ? 'Keeps supported extras with the media item. Executables, scripts, and archives remain excluded by policy.' : 'Provisionarr translates this into the correct native ARR setting.')}</small></span><input id="${id}" data-service="${service}" data-group="${group}" data-setting="${setting}" type="checkbox" ${checked ? 'checked' : ''}></label>`;
  }

  function orchestrationConnectionCard(connection, service = {}) {
    const stored = connection.apiKeySet || (connection.usernameSet && connection.passwordSet);
    const state = service.connected ? 'Connected' : stored ? 'Connection failed' : 'Not connected';
    const kinds = { sonarr: 'TELEVISION', radarr: 'MOVIES', prowlarr: 'INDEXERS', qbittorrent: 'DOWNLOADS' },
      ports = { sonarr: '8989', radarr: '7878', prowlarr: '9696', qbittorrent: '8080' };
    const credentials =
      connection.id === 'qbittorrent'
        ? `<div class="form-grid two"><label>Username<input name="username" value="" placeholder="${connection.usernameSet ? 'Saved. Leave blank to keep it.' : 'qBittorrent username'}" ${connection.usernameSet ? '' : 'required'} autocomplete="username" spellcheck="false"></label><label>Password<input name="password" type="password" value="" placeholder="${connection.passwordSet ? 'Saved. Leave blank to keep it.' : 'qBittorrent password'}" ${connection.passwordSet ? '' : 'required'} autocomplete="new-password"></label></div>`
        : `<label>API key<input name="apiKey" type="password" value="" placeholder="${connection.apiKeySet ? 'Saved. Leave blank to keep it.' : 'Paste the API key'}" ${connection.apiKeySet ? '' : 'required'} autocomplete="new-password" spellcheck="false"></label>`;
    const credentialSet =
      connection.id === 'qbittorrent'
        ? connection.usernameSet && connection.passwordSet
        : connection.apiKeySet;
    return `<form class="orchestration-connection" data-connection-service="${esc(connection.id)}"><header><div><small>${esc(kinds[connection.id] || 'SERVICE')}</small><h2>${esc(connection.label)}</h2></div><span class="service-state"><i class="status-light ${service.connected ? 'good' : ''}"></i>${esc(state)}</span></header><label>Service URL<input name="url" type="url" value="${esc(connection.url || '')}" placeholder="http://server:${ports[connection.id] || ''}" required autocomplete="url" spellcheck="false"></label>${credentials}<div class="connection-save"><span>${credentialSet ? 'Credentials are stored on the server and never returned to this page.' : 'Enter the credentials from this service.'}</span><button class="secondary" type="submit">Test and save</button></div><p class="connection-feedback" role="status" aria-live="polite" hidden></p></form>`;
  }

  function orchestrationCompatibility(service) {
    const checkLabels = {
      authenticated: 'Service connection',
      health: 'Service health',
      enabled_indexer: 'Enabled indexer',
      sonarr_link: 'Sonarr link',
      radarr_link: 'Radarr link',
      authenticated_version: 'Service connection',
      default_save_path: 'Default save location',
      queue_visibility: 'Queue visibility',
    };
    const checks = (service.compatibility?.checks || [])
      .map((check) => {
        const pass = check.ok === true || check.state === 'pass',
          unknown = check.state === 'unknown';
        return `<li class="${pass ? 'pass' : unknown ? 'unknown' : 'fail'}"><i>${pass ? '✓' : unknown ? '?' : '!'}</i><span><strong>${esc(check.label || checkLabels[check.id] || check.id)}</strong><small>${esc(check.message || check.summary || 'No detail available.')}</small></span></li>`;
      })
      .join('');
    const summary =
      service.compatibility?.summary ||
      (service.compatibility?.state === 'ready'
        ? 'Ready for guided management.'
        : service.compatibility?.state === 'needs_configuration'
          ? 'Connected, but setup needs attention.'
          : 'Connection report unavailable.');
    return `<section class="compatibility-report"><header><div><small>COMPATIBILITY</small><h3>${esc(summary)}</h3></div><span>${esc(service.version || 'No version')}</span></header><ul>${checks}</ul></section>`;
  }

  function orchestrationSupportCard(service) {
    const ready = service.compatibility?.state === 'ready';
    return `<article class="orchestration-service support-service ${service.connected ? 'connected' : ''}"><header><div><small>${service.id === 'prowlarr' ? 'INDEXERS' : 'DOWNLOAD CLIENT'}</small><h2>${esc(service.label)}</h2></div><span class="service-state"><i class="status-light ${ready ? 'good' : service.connected ? 'warning' : ''}"></i>${ready ? 'Ready' : service.connected ? 'Needs setup' : 'Unavailable'}</span></header>${service.warnings?.length ? `<div class="orchestration-warning">${service.warnings.map(esc).join(' ')}</div>` : ''}${orchestrationCompatibility(service)}</article>`;
  }

  function orchestrationServiceCard(service, current = {}) {
    const root = service.rootFolders?.[0],
      profile = service.qualityProfiles?.[0],
      client = service.downloadClients?.find((item) => item.enabled) || service.downloadClients?.[0];
    const warning = service.warnings?.length
      ? `<div class="orchestration-warning">${service.warnings.map(esc).join(' ')}</div>`
      : '';
    return `<article class="orchestration-service ${service.connected ? 'connected' : ''}"><header><div><small>${service.id === 'sonarr' ? 'TELEVISION' : 'MOVIES'}</small><h2>${esc(service.label)}</h2></div><span class="service-state"><i class="status-light ${service.compatibility?.ready ? 'good' : ''}"></i>${service.compatibility?.ready ? 'Ready' : service.connected ? 'Needs setup' : 'Unavailable'}</span></header><dl><div><dt>Version</dt><dd>${esc(service.version || 'Unavailable')}</dd></div><div><dt>Library location</dt><dd>${esc(root?.path || 'Not configured')}</dd></div><div><dt>Default quality</dt><dd>${esc(profile?.name || 'Not configured')}</dd></div><div><dt>Download client</dt><dd>${esc(client?.name || 'Not configured')}</dd></div></dl>${warning}${orchestrationCompatibility(service)}<fieldset ${service.connected ? '' : 'disabled'}><legend>Sensible media handling</legend>${orchestrationToggle(service.id, 'mediaManagement', 'renameFiles', current.mediaManagement?.renameFiles)}${orchestrationToggle(service.id, 'mediaManagement', 'replaceIllegalCharacters', current.mediaManagement?.replaceIllegalCharacters)}${orchestrationToggle(service.id, 'mediaManagement', 'importExtraFiles', current.mediaManagement?.importExtraFiles)}${orchestrationToggle(service.id, 'downloadHandling', 'completedDownloadHandling', current.downloadHandling?.completedDownloadHandling)}${orchestrationToggle(service.id, 'downloadHandling', 'removeCompletedDownloads', current.downloadHandling?.removeCompletedDownloads)}</fieldset></article>`;
  }

  async function saveOrchestrationConnection(form) {
    const current = viewGuard();
    const service = form.dataset.connectionService,
      button = form.querySelector('button[type="submit"]'),
      fields = new FormData(form);
    button.disabled = true;
    button.textContent = 'Testing…';
    try {
      const body =
        service === 'qbittorrent'
          ? { url: fields.get('url'), username: fields.get('username'), password: fields.get('password') }
          : { url: fields.get('url'), apiKey: fields.get('apiKey') };
      const result = await api(`/api/admin/orchestration/connections/${encodeURIComponent(service)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (!current()) return;
      const inventory = guidedSetupState.inventory;
      if (inventory) {
        inventory.connections = (inventory.connections || []).map((connection) =>
          connection.id === service ? result.connection : connection,
        );
        for (const group of ['services', 'supportServices'])
          inventory[group] = (inventory[group] || []).map((item) =>
            item.id === service ? result.service : item,
          );
      }
      const template = document.createElement('template');
      template.innerHTML = orchestrationConnectionCard(result.connection, result.service);
      const replacement = template.content.firstElementChild;
      form.replaceWith(replacement);
      replacement.onsubmit = (event) => {
        event.preventDefault();
        saveOrchestrationConnection(replacement);
      };
      const feedback = replacement.querySelector('.connection-feedback');
      feedback.textContent = result.message;
      feedback.hidden = false;
      if (inventory) {
        const readiness = guidedReadiness(inventory),
          next = $('#guided-next-step'),
          stepStatus = $('.guided-step-copy>span');
        if (next) next.disabled = !readiness.connected;
        if (stepStatus) stepStatus.textContent = guidedStepStatus(readiness, 1);
        $('#orchestration-steps').innerHTML = guidedStepIndicator(readiness);
        bindGuidedStepControls(inventory);
      }
    } catch (error) {
      const feedback = form.querySelector('.connection-feedback');
      if (feedback) {
        feedback.textContent = error.message;
        feedback.hidden = false;
        feedback.classList.add('error');
      }
      button.disabled = false;
      button.textContent = 'Test and save';
    }
  }

  function orchestrationDesired() {
    const desired = {};
    $$('[data-service][data-group][data-setting]').forEach((input) => {
      desired[input.dataset.service] ??= {};
      desired[input.dataset.service][input.dataset.group] ??= {};
      desired[input.dataset.service][input.dataset.group][input.dataset.setting] = input.checked;
    });
    return desired;
  }

  function orchestrationValue(value) {
    return value === true ? 'On' : value === false ? 'Off' : 'Not set';
  }

  function maskedServiceUrl(value) {
    try {
      const parsed = new URL(value);
      return `${parsed.protocol}//••••${parsed.port ? `:${parsed.port}` : ''}`;
    } catch {
      return 'Private service URL';
    }
  }

  function prowlarrLinkForm(connections) {
    const byId = Object.fromEntries((connections || []).map((connection) => [connection.id, connection])),
      value = (id) => byId[id]?.url || '';
    return `<section class="orchestration-intro orchestration-defaults"><div><small>PROWLARR APPLICATION LINKS</small><h2>Connect Prowlarr to Sonarr and Radarr</h2><p>Review the callback and service addresses Prowlarr will use. Private HTTP addresses are supported. API keys stay on the server and never enter this page.</p></div></section><form id="prowlarr-links-form" class="prowlarr-links-card"><div class="form-grid two"><label>Prowlarr callback URL<input name="prowlarrUrl" type="url" value="${esc(value('prowlarr'))}" placeholder="http://prowlarr:9696" required autocomplete="url" spellcheck="false"><small>Address Prowlarr uses to send indexer results.</small></label><label>Sonarr URL<input name="sonarrUrl" type="url" value="${esc(value('sonarr'))}" placeholder="http://sonarr:8989" required autocomplete="url" spellcheck="false"><small>Private HTTP is fine on your home network.</small></label><label>Radarr URL<input name="radarrUrl" type="url" value="${esc(value('radarr'))}" placeholder="http://radarr:7878" required autocomplete="url" spellcheck="false"><small>Use the address reachable from Prowlarr.</small></label><fieldset class="sync-choice"><legend>Indexer synchronization</legend><label><input type="radio" name="syncLevel" value="fullSync" checked> Full sync <small>Prowlarr manages the linked indexers.</small></label><label><input type="radio" name="syncLevel" value="addOnly"> Add-only <small>New indexers are added without changing existing ones.</small></label></fieldset></div><div class="orchestration-actions"><div><strong>Preview before saving links.</strong><span>Prowlarr will be changed only after you review and confirm its redacted plan.</span></div><button class="request-button" id="review-prowlarr-links" type="submit">Review Prowlarr links</button></div></form><section id="prowlarr-links-plan" class="orchestration-plan"><div class="empty">Your Prowlarr link preview will appear here.</div></section>`;
  }

  async function reviewProwlarrLinks(form) {
    const current = viewGuard();
    const button = form.querySelector('button[type="submit"]'),
      output = $('#prowlarr-links-plan'),
      fields = new FormData(form);
    button.disabled = true;
    button.textContent = 'Reviewing…';
    output.innerHTML = '<div class="empty">Checking Prowlarr application links…</div>';
    try {
      const result = await api('/api/admin/orchestration/prowlarr/plan', {
        method: 'POST',
        body: JSON.stringify({
          prowlarrUrl: fields.get('prowlarrUrl'),
          sonarrUrl: fields.get('sonarrUrl'),
          radarrUrl: fields.get('radarrUrl'),
          syncLevel: fields.get('syncLevel') || 'fullSync',
        }),
      });
      if (!current()) return;
      const changes = result.plan?.changes || [];
      if (!changes.length) {
        output.innerHTML =
          '<div class="all-clear"><strong>No Prowlarr changes needed.</strong><span>Both application links already match these choices.</span></div>';
        return;
      }
      const rows = changes
        .map(
          (change) =>
            `<article class="orchestration-change"><div><small>${esc(String(change.service || 'service').toUpperCase())} · PROWLARR LINK</small><strong>${esc(change.action === 'create' ? 'Create application link' : 'Update application link')}</strong></div><span>${esc(change.action === 'create' ? 'Not linked' : 'Existing link')}</span><b>→</b><span class="proposed">${esc(maskedServiceUrl(change.applicationUrl))}</span></article>`,
        )
        .join('');
      output.innerHTML = `<header><div><small>REDACTED PREVIEW</small><h2>${changes.length} Prowlarr ${changes.length === 1 ? 'link' : 'links'} proposed</h2></div><time>${new Date(result.generatedAt).toLocaleTimeString()}</time></header>${rows}<div class="orchestration-safety"><strong>Nothing has been changed.</strong><span>URLs are masked in this preview. API keys are held by Provisionarr on the server and are never returned to the browser.</span></div><div class="orchestration-apply"><div><strong>${result.canApply ? 'Ready to apply after confirmation.' : 'Apply is locked on this development instance.'}</strong><span>${result.canApply ? `This plan expires at ${new Date(result.expiresAt).toLocaleTimeString()}.` : 'The preview is available for review; enable the write workflow only on the instance intended to manage Prowlarr.'}</span></div><button class="request-button" id="apply-prowlarr-links" type="button" ${result.canApply ? '' : 'disabled'}>${result.canApply ? 'Apply Prowlarr links' : 'Apply locked'}</button></div>`;
      if (result.canApply) $('#apply-prowlarr-links').onclick = () => applyProwlarrLinks(result.planId);
    } catch (error) {
      output.innerHTML = errorPanel(error.message, '#/guided-setup');
      bindRetry();
    } finally {
      button.disabled = false;
      button.textContent = 'Review Prowlarr links';
    }
  }

  async function applyProwlarrLinks(planId) {
    const current = viewGuard();
    if (
      !confirm(
        'Apply the reviewed Prowlarr application links? Provisionarr will test each link first and keep a rollback backup.',
      )
    )
      return;
    const button = $('#apply-prowlarr-links');
    button.disabled = true;
    button.textContent = 'Applying…';
    try {
      const result = await api(
        `/api/admin/orchestration/prowlarr/plans/${encodeURIComponent(planId)}/apply`,
        { method: 'POST', body: '{}' },
      );
      if (!current()) return;
      showToast(result.message);
      guidedSetupState.step = 5;
      await renderOrchestrationBackups();
      refreshAfter(current, renderGuidedSetup, 700);
    } catch (error) {
      showToast(error.message);
      button.disabled = false;
      button.textContent = 'Try again';
    }
  }

  async function reviewOrchestrationPlan() {
    const current = viewGuard();
    const button = $('#review-orchestration'),
      output = $('#orchestration-plan');
    button.disabled = true;
    button.textContent = 'Reviewing…';
    output.innerHTML = '<div class="empty">Comparing your choices with Sonarr and Radarr…</div>';
    try {
      const { plan, planId, canApply, expiresAt, generatedAt } = await api('/api/admin/orchestration/plan', {
        method: 'POST',
        body: JSON.stringify({ desired: orchestrationDesired() }),
      });
      if (!current()) return;
      if (plan.isEmpty) {
        output.innerHTML =
          '<div class="all-clear"><strong>No changes needed.</strong><span>Sonarr and Radarr already match these choices.</span></div>';
        return;
      }
      const rows = plan.changes
        .map(
          (change) =>
            `<article class="orchestration-change"><div><small>${esc(change.service.toUpperCase())} · ${esc(change.group === 'mediaManagement' ? 'MEDIA HANDLING' : 'DOWNLOAD HANDLING')}</small><strong>${esc(orchestrationLabels[change.setting] || change.setting)}</strong></div><span>${esc(orchestrationValue(change.before))}</span><b>→</b><span class="proposed">${esc(orchestrationValue(change.after))}</span></article>`,
        )
        .join('');
      output.innerHTML = `<header><div><small>SAFE PREVIEW</small><h2>${plan.changes.length} proposed ${plan.changes.length === 1 ? 'change' : 'changes'}</h2></div><time>${new Date(generatedAt).toLocaleTimeString()}</time></header>${rows}<div class="orchestration-safety"><strong>Nothing has been changed.</strong><span>Only the settings shown above are allowlisted. Passwords, API keys, paths, indexers, and destructive controls are outside this workflow.</span></div><div class="orchestration-apply"><div><strong>${canApply ? 'Backup and rollback are ready.' : 'Live changes are locked on this development instance.'}</strong><span>${canApply ? `This reviewed plan expires at ${new Date(expiresAt).toLocaleTimeString()}. A private backup is created before the first change.` : 'Preview is fully functional. Enable orchestration writes only on an instance intended to manage its connected ARR services.'}</span></div><button class="request-button" id="apply-orchestration" type="button" ${canApply ? '' : 'disabled'}>${canApply ? `Apply ${plan.changes.length} ${plan.changes.length === 1 ? 'change' : 'changes'}` : 'Apply locked'}</button></div>`;
      if (canApply) $('#apply-orchestration').onclick = () => applyReviewedOrchestration(planId);
    } catch (error) {
      output.innerHTML = errorPanel(error.message, '#/guided-setup');
      bindRetry();
    } finally {
      button.disabled = false;
      button.textContent = 'Review changes';
    }
  }

  async function applyReviewedOrchestration(planId) {
    const current = viewGuard();
    if (
      !confirm(
        'Apply only the reviewed settings? Provisionarr will create a private backup first and automatically restore completed steps if a later step fails.',
      )
    )
      return;
    const button = $('#apply-orchestration');
    button.disabled = true;
    button.textContent = 'Applying safely…';
    try {
      const result = await api(`/api/admin/orchestration/plans/${encodeURIComponent(planId)}/apply`, {
        method: 'POST',
        body: '{}',
      });
      if (!current()) return;
      showToast(result.message);
      await renderOrchestrationBackups();
      refreshAfter(current, renderGuidedSetup, 700);
    } catch (error) {
      showToast(error.message);
      button.disabled = false;
      button.textContent = 'Try again';
    }
  }

  async function rollbackOrchestration(id) {
    const current = viewGuard();
    if (
      !confirm(
        'Restore this complete Sonarr and Radarr settings backup? Provisionarr will only restore the allowlisted configuration resources captured before the change.',
      )
    )
      return;
    try {
      const result = await api(`/api/admin/orchestration/backups/${encodeURIComponent(id)}/rollback`, {
        method: 'POST',
        body: '{}',
      });
      if (!current()) return;
      showToast(result.message);
      await renderOrchestrationBackups();
      refreshAfter(current, renderGuidedSetup, 700);
    } catch (error) {
      showToast(error.message);
    }
  }

  async function renderOrchestrationBackups() {
    const current = viewGuard();
    const target = $('#orchestration-backups');
    if (!target) return;
    try {
      const data = await api('/api/admin/orchestration/backups');
      if (!current()) return;
      const rows = (data.backups || [])
        .map(
          (backup) =>
            `<article class="orchestration-backup"><div><strong>${new Date(backup.createdAt).toLocaleString()}</strong><span>${esc(String(backup.status || 'created').replaceAll('_', ' '))} · ${Number(backup.resourceCount || 0)} protected resources</span></div>${data.writesEnabled && backup.status === 'applied' ? `<button class="secondary" data-rollback="${esc(backup.id)}" type="button">Roll back</button>` : ''}</article>`,
        )
        .join('');
      target.innerHTML = `<header><div><small>RECOVERY</small><h2>Configuration backups</h2></div><span>${data.writesEnabled ? 'Rollback ready' : 'Writes locked'}</span></header>${rows || '<div class="empty compact-empty">No orchestration backups yet.</div>'}`;
      $$('[data-rollback]').forEach(
        (button) => (button.onclick = () => rollbackOrchestration(button.dataset.rollback)),
      );
    } catch (error) {
      target.innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
  }

  async function generateStackBundle(form) {
    const current = viewGuard();
    const output = $('#stack-bundle-output'),
      button = form.querySelector('button[type="submit"]'),
      fields = new FormData(form);
    button.disabled = true;
    button.textContent = 'Generating…';
    try {
      const body = {
        mode: fields.get('mode') || bootstrap.setupMode || 'managed',
        configRoot: fields.get('configRoot'),
        mediaRoot: fields.get('mediaRoot'),
        downloadRoot: fields.get('downloadRoot'),
        puid: Number(fields.get('puid')),
        pgid: Number(fields.get('pgid')),
        timezone: fields.get('timezone'),
      };
      const result = await api('/api/admin/installer/compose', {
          method: 'POST',
          body: JSON.stringify(body),
        }),
        files = result.bundle.files || {};
      if (!current()) return;
      output.innerHTML = Object.entries(files)
        .map(
          ([name, content]) =>
            `<article class="bundle-file"><header><strong>${esc(name)}</strong><button class="secondary" data-bundle-file="${esc(name)}" type="button">Download</button></header><pre>${esc(content)}</pre></article>`,
        )
        .join('');
      $$('[data-bundle-file]').forEach(
        (download) =>
          (download.onclick = () => {
            const name = download.dataset.bundleFile,
              blob = new Blob([files[name]], { type: 'text/plain;charset=utf-8' }),
              link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = name;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          }),
      );
      showToast('Reviewable stack files generated. Nothing was executed.');
    } catch (error) {
      output.innerHTML = errorPanel(error.message, '#/guided-setup');
      bindRetry();
    } finally {
      button.disabled = false;
      button.textContent = 'Generate files';
    }
  }

  const guidedSetupSteps = [
    { number: 1, label: 'Connect services' },
    { number: 2, label: 'Library paths' },
    { number: 3, label: 'qBittorrent' },
    { number: 4, label: 'Prowlarr' },
    { number: 5, label: 'Verify ready' },
  ];

  function guidedModePicker() {
    return `<section class="setup-mode-picker"><header><h2>How do you want to set up Provisionarr?</h2><p>Choose the path that matches the media services on this server. You can change this choice before applying a reviewed setup.</p></header><div class="setup-mode-options"><button class="setup-mode-option" data-setup-mode="existing" type="button"><span>Connect an existing stack</span><strong>I already run Sonarr, Radarr, Prowlarr, and qBittorrent.</strong><small>Provisionarr will test and save the private addresses and credentials you provide.</small></button><button class="setup-mode-option" data-setup-mode="managed" type="button"><span>Create a managed stack</span><strong>Install and configure the four services with Provisionarr.</strong><small>Provisionarr will prepare the containers, connect them, and guide each reviewed setting.</small></button></div><p class="setup-mode-boundary">VPN installation and provider configuration remain outside this setup.</p></section>`;
  }

  async function saveGuidedSetupMode(mode) {
    const current = viewGuard();
    const buttons = $$('[data-setup-mode]');
    buttons.forEach((button) => (button.disabled = true));
    try {
      const result = await api('/api/admin/orchestration/mode', {
        method: 'PUT',
        body: JSON.stringify({ mode }),
      });
      bootstrap.setupMode = result.mode;
      guidedSetupState.step = 1;
      guidedSetupState.values = {};
      if (!current()) return;
      await renderGuidedSetup();
    } catch (error) {
      buttons.forEach((button) => (button.disabled = false));
      showToast(error.message);
    }
  }

  function guidedManagedServicesSection(inventory) {
    const readiness = guidedReadiness(inventory),
      services = [...(inventory.services || []), ...(inventory.supportServices || [])];
    const cards = services
      .map(
        (service) =>
          `<article class="managed-service-row"><div><strong>${esc(service.label)}</strong><span>${service.connected ? 'Service detected and authenticated.' : 'Waiting for the managed service.'}</span></div><b class="service-state"><i class="status-light ${service.connected ? 'good' : ''}"></i>${service.connected ? 'Connected' : 'Not running'}</b></article>`,
      )
      .join('');
    return `<section class="guided-step-copy"><div><small>STEP 1 OF 5</small><h2>Install the managed services</h2><p>Provisionarr prepares Sonarr, Radarr, Prowlarr, and qBittorrent, then stores their generated connections on the server.</p></div><span>${readiness.connected ? 'Services available' : 'Installation needed'}</span></section><section class="managed-service-list">${cards}</section>${readiness.connected ? '<div class="guided-step-actions"><button class="request-button" id="guided-next-step" type="button">Continue to library paths</button></div>' : `<section class="bundle-builder managed-bundle"><header><div><h2>Prepare the managed stack</h2><p>Choose host folders and identity values. Provisionarr will show the generated files before any installation action.</p></div></header><form id="stack-bundle-form" class="form-grid two"><input type="hidden" name="mode" value="managed"><label>Configuration root<input name="configRoot" value="/srv/provisionarr/config" required></label><label>Media root<input name="mediaRoot" value="/srv/provisionarr/media" required></label><label>Download root<input name="downloadRoot" value="/srv/provisionarr/downloads" required></label><label>Timezone<input name="timezone" value="Etc/UTC" required></label><label>User ID<input name="puid" type="number" min="1" value="1000" required></label><label>Group ID<input name="pgid" type="number" min="1" value="1000" required></label><button class="request-button" type="submit">Review managed stack</button></form><div id="stack-bundle-output" class="bundle-files"><div class="empty compact-empty">No managed stack has been prepared.</div></div></section>`}`;
  }

  function guidedService(inventory, id) {
    return (
      [...(inventory?.services || []), ...(inventory?.supportServices || [])].find(
        (service) => service.id === id,
      ) || {}
    );
  }

  function guidedConnection(inventory, id) {
    return (inventory?.connections || []).find((connection) => connection.id === id) || {};
  }

  function guidedHasConnected(inventory, id) {
    return guidedService(inventory, id).connected === true;
  }

  function guidedHasRoot(service) {
    return (
      Array.isArray(service?.rootFolders) &&
      service.rootFolders.some((root) => root?.path && root.accessible !== false)
    );
  }

  function guidedHasDownloadClient(service) {
    return (
      Array.isArray(service?.downloadClients) &&
      service.downloadClients.some((client) => client?.enabled !== false && client?.enable !== false)
    );
  }

  function guidedHasProwlarrLinks(service) {
    if (service?.compatibility?.state === 'ready' || service?.compatibility?.ready === true) return true;
    const checks = service?.compatibility?.checks || [];
    return ['sonarr_link', 'radarr_link'].every((id) =>
      checks.some((check) => check.id === id && (check.ok === true || check.state === 'pass')),
    );
  }

  function guidedReadiness(inventory) {
    const sonarr = guidedService(inventory, 'sonarr'),
      radarr = guidedService(inventory, 'radarr'),
      qbit = guidedService(inventory, 'qbittorrent'),
      prowlarr = guidedService(inventory, 'prowlarr');
    const connected = ['sonarr', 'radarr', 'qbittorrent', 'prowlarr'].every((id) =>
      guidedHasConnected(inventory, id),
    );
    const paths = guidedHasRoot(sonarr) && guidedHasRoot(radarr);
    const clients = guidedHasDownloadClient(sonarr) && guidedHasDownloadClient(radarr);
    const links = guidedHasProwlarrLinks(prowlarr);
    const qbitReady =
      qbit.compatibility?.state === 'ready' ||
      qbit.compatibility?.ready === true ||
      (qbit.connected === true &&
        (qbit.compatibility?.checks || []).every((check) => check.ok === true || check.state === 'pass'));
    return {
      connected,
      paths,
      clients,
      qbitReady,
      links,
      ready: connected && paths && clients && links && qbitReady,
    };
  }

  function guidedFirstIncomplete(readiness) {
    if (!readiness.connected) return 1;
    if (!readiness.paths) return 2;
    if (!readiness.clients || !readiness.qbitReady) return 3;
    if (!readiness.links) return 4;
    return 5;
  }

  function guidedDefaultValues(inventory) {
    const sonarr = guidedService(inventory, 'sonarr'),
      radarr = guidedService(inventory, 'radarr'),
      qbit = guidedConnection(inventory, 'qbittorrent');
    return {
      sonarrRoot:
        guidedSetupState.values.sonarrRoot || sonarr.rootFolders?.find((root) => root.path)?.path || '/tv',
      radarrRoot:
        guidedSetupState.values.radarrRoot ||
        radarr.rootFolders?.find((root) => root.path)?.path ||
        '/movies',
      qbittorrentUrl: guidedSetupState.values.qbittorrentUrl || qbit.url || 'http://qbittorrent:8080',
      qbittorrentUsername: guidedSetupState.values.qbittorrentUsername || '',
      qbittorrentPassword: guidedSetupState.values.qbittorrentPassword || '',
      sonarrCategory: guidedSetupState.values.sonarrCategory || 'tv-sonarr',
      radarrCategory: guidedSetupState.values.radarrCategory || 'radarr',
    };
  }

  function guidedValueFields() {
    $$('[data-guided-field]').forEach((field) => {
      guidedSetupState.values[field.dataset.guidedField] = field.value;
    });
  }

  function guidedStepIndicator(readiness) {
    const firstIncomplete = guidedFirstIncomplete(readiness);
    return guidedSetupSteps
      .map((step) => {
        const complete = step.number < firstIncomplete || (step.number === 5 && readiness.ready);
        const active = guidedSetupState.step === step.number;
        const label =
          step.number === 1 && bootstrap.setupMode === 'managed' ? 'Install services' : step.label;
        return `<li class="${complete ? 'done ' : ''}${active ? 'active' : ''}" data-setup-step="${step.number}" tabindex="0" role="button" aria-current="${active ? 'step' : 'false'}"><span class="step-number">${complete ? '✓' : step.number}</span><span>${esc(label)}</span></li>`;
      })
      .join('');
  }

  function guidedStepStatus(readiness, step) {
    const statuses = {
      1: readiness.connected,
      2: readiness.paths,
      3: readiness.clients && readiness.qbitReady,
      4: readiness.links,
      5: readiness.ready,
    };
    return statuses[step] ? 'Ready' : step < guidedFirstIncomplete(readiness) ? 'Ready' : 'Needs setup';
  }

  function guidedSetupConnectionSection(inventory) {
    const byId = Object.fromEntries(
      [...(inventory.services || []), ...(inventory.supportServices || [])].map((service) => [
        service.id,
        service,
      ]),
    );
    const readiness = guidedReadiness(inventory);
    return `<section class="guided-step-copy"><div><small>STEP 1 OF 5</small><h2>Connect the services you already run</h2><p>Provisionarr tests each address before it saves the connection. Credentials stay on the server and are never returned to this page.</p></div><span>${guidedStepStatus(readiness, 1)}</span></section><div class="orchestration-connections">${(inventory.connections || []).map((connection) => orchestrationConnectionCard(connection, byId[connection.id])).join('')}</div><div class="guided-step-actions"><button class="request-button" id="guided-next-step" type="button" ${readiness.connected ? '' : 'disabled'}>Continue to library paths</button></div>`;
  }

  function guidedPathsSection(inventory) {
    const values = guidedDefaultValues(inventory),
      readiness = guidedReadiness(inventory);
    return `<section class="guided-step-copy"><div><small>STEP 2 OF 5</small><h2>Set library paths</h2><p>These are the library locations Sonarr and Radarr will use. Enter paths as they appear inside those services.</p></div><span>${guidedStepStatus(readiness, 2)}</span></section><form id="guided-paths-form" class="guided-form"><div class="form-grid two"><label for="guided-sonarr-root">Sonarr library path<input id="guided-sonarr-root" data-guided-field="sonarrRoot" name="sonarrRoot" value="${esc(values.sonarrRoot)}" required autocomplete="off" spellcheck="false"><small>Default: /tv</small></label><label for="guided-radarr-root">Radarr library path<input id="guided-radarr-root" data-guided-field="radarrRoot" name="radarrRoot" value="${esc(values.radarrRoot)}" required autocomplete="off" spellcheck="false"><small>Default: /movies</small></label></div><div class="guided-note"><strong>Paths are service-specific.</strong><span>Use the path that Sonarr or Radarr can access. Provisionarr does not inspect or move files while applying this setup.</span></div><div class="guided-step-actions"><button class="secondary" id="guided-back-step" type="button">Back</button><button class="request-button" type="submit">Continue to qBittorrent</button></div></form>`;
  }

  function guidedQbitSection(inventory) {
    const values = guidedDefaultValues(inventory),
      readiness = guidedReadiness(inventory),
      connection = guidedConnection(inventory, 'qbittorrent'),
      saved = Boolean(connection.usernameSet && connection.passwordSet);
    return `<section class="guided-step-copy"><div><small>STEP 3 OF 5</small><h2>Link qBittorrent</h2><p>Provisionarr will add qBittorrent to both ARR services, using the categories below. Leave saved credentials blank to keep them server-side.</p></div><span>${guidedStepStatus(readiness, 3)}</span></section><form id="guided-qbit-form" class="guided-form"><div class="form-grid two"><label for="guided-qbit-url">qBittorrent address<input id="guided-qbit-url" data-guided-field="qbittorrentUrl" name="qbittorrentUrl" type="url" value="${esc(values.qbittorrentUrl)}" required autocomplete="url" spellcheck="false"><small>Address reachable from Sonarr and Radarr.</small></label><label for="guided-qbit-user">qBittorrent username<input id="guided-qbit-user" data-guided-field="qbittorrentUsername" name="qbittorrentUsername" value="${esc(values.qbittorrentUsername)}" placeholder="${saved ? 'Saved on server. Leave blank to keep it.' : 'Username'}" autocomplete="username" spellcheck="false"></label><label for="guided-qbit-password">qBittorrent password<input id="guided-qbit-password" data-guided-field="qbittorrentPassword" name="qbittorrentPassword" type="password" value="" placeholder="${saved ? 'Saved on server. Leave blank to keep it.' : 'Password'}" autocomplete="current-password"></label><label for="guided-sonarr-category">Sonarr category<input id="guided-sonarr-category" data-guided-field="sonarrCategory" name="sonarrCategory" value="${esc(values.sonarrCategory)}" required autocomplete="off" spellcheck="false"><small>Default: tv-sonarr</small></label><label for="guided-radarr-category">Radarr category<input id="guided-radarr-category" data-guided-field="radarrCategory" name="radarrCategory" value="${esc(values.radarrCategory)}" required autocomplete="off" spellcheck="false"><small>Default: radarr</small></label></div><div class="guided-note"><strong>Passwords are never shown in the review.</strong><span>The plan only displays redacted connection status. qBittorrent credentials remain in Provisionarr’s private server configuration.</span></div><div class="guided-step-actions"><button class="secondary" id="guided-back-step" type="button">Back</button><button class="request-button" type="submit">Review qBittorrent setup</button></div></form><section id="guided-bootstrap-plan" class="orchestration-plan"><div class="empty">Your redacted setup review will appear here.</div></section>`;
  }

  function guidedProwlarrSection(inventory) {
    const readiness = guidedReadiness(inventory);
    return `<section class="guided-step-copy"><div><small>STEP 4 OF 5</small><h2>Link Prowlarr</h2><p>Prowlarr sends indexer results to Sonarr and Radarr. Review the two application links, then apply them only after confirmation.</p></div><span>${guidedStepStatus(readiness, 4)}</span></section>${prowlarrLinkForm(inventory.connections)}<div class="guided-step-actions"><button class="secondary" id="guided-back-step" type="button">Back</button></div>`;
  }

  function guidedVerificationSection(inventory) {
    const readiness = guidedReadiness(inventory),
      checks = [
        [
          'Services connected',
          readiness.connected,
          'Sonarr, Radarr, qBittorrent, and Prowlarr respond to their saved connections.',
        ],
        ['Library paths', readiness.paths, 'Sonarr and Radarr report an accessible library root.'],
        [
          'qBittorrent linked',
          readiness.clients && readiness.qbitReady,
          'Both ARR services report an enabled qBittorrent download client.',
        ],
        [
          'Prowlarr linked',
          readiness.links,
          'Prowlarr reports application links for Sonarr and Radarr. Indexer providers can be added separately.',
        ],
      ];
    const rows = checks
      .map(
        ([label, pass, message]) =>
          `<li class="${pass ? 'pass' : 'fail'}"><i aria-hidden="true">${pass ? '✓' : '!'}</i><span><strong>${esc(label)}</strong><small>${esc(pass ? message : `${message} Open the matching setup step to correct it.`)}</small></span></li>`,
      )
      .join('');
    return `<section class="guided-step-copy"><div><small>STEP 5 OF 5</small><h2>Verify the stack</h2><p>These results come from the current inventory response. Refresh after any change to confirm the live services agree.</p></div><span>${readiness.ready ? 'Ready' : 'Needs setup'}</span></section><section class="guided-verification ${readiness.ready ? 'ready' : ''}"><ul>${rows}</ul><div class="guided-step-actions"><button class="secondary" id="guided-refresh-inventory" type="button">Refresh inventory</button>${readiness.ready ? '<span class="guided-ready-message">Provisionarr is ready to manage requests through the connected ARR stack.</span><button class="request-button" id="guided-finish-setup" type="button">Finish setup</button>' : `<button class="request-button" id="guided-fix-step" type="button">Open ${esc(guidedSetupSteps[guidedFirstIncomplete(readiness) - 1].label)}</button>`}</div></section>`;
  }

  function guidedChangeLabel(change) {
    const service = String(change.service || '').toLowerCase(),
      name =
        service === 'sonarr'
          ? 'Sonarr'
          : service === 'radarr'
            ? 'Radarr'
            : service === 'qbittorrent'
              ? 'qBittorrent'
              : 'ARR service',
      kind = String(change.kind || '').toLowerCase();
    if (kind.includes('root') || kind.includes('path')) return `${name} library path`;
    if (kind.includes('download') || kind.includes('client')) return `${name} download client`;
    if (kind.includes('categor')) return `${name} download category`;
    if (kind.includes('credential') || kind.includes('connection')) return `${name} connection`;
    return `${name} setup setting`;
  }

  function guidedPlanValue(change, side) {
    const kind = String(change.kind || '').toLowerCase(),
      value = change?.[side];
    if (kind.includes('root') || kind.includes('path')) {
      if (side === 'after') {
        const service = String(change.service || '').toLowerCase();
        return service === 'sonarr'
          ? guidedSetupState.values.sonarrRoot
          : service === 'radarr'
            ? guidedSetupState.values.radarrRoot
            : 'Selected path';
      }
      return value ? 'Existing path hidden' : 'Not configured';
    }
    if (
      kind.includes('download') ||
      kind.includes('client') ||
      kind.includes('credential') ||
      kind.includes('connection') ||
      kind.includes('categor')
    )
      return value ? (side === 'after' ? 'Configured' : 'Existing configuration') : 'Not configured';
    if (typeof value === 'boolean') return value ? 'On' : 'Off';
    if (value == null || value === '') return 'Not configured';
    return side === 'after' ? 'Configured' : 'Existing configuration';
  }

  function guidedPlanMarkup(result) {
    const plan = result.plan || {},
      changes = plan.changes || [];
    if (plan.isEmpty || !changes.length)
      return `<div class="all-clear"><strong>No bootstrap changes are needed.</strong><span>Sonarr, Radarr, and qBittorrent already match the reviewed setup values.</span><div class="guided-step-actions"><button class="request-button" id="guided-after-bootstrap" type="button">Continue to Prowlarr</button></div></div>`;
    const rows = changes
      .map(
        (change) =>
          `<article class="orchestration-change"><div><small>${esc(String(change.service || 'ARR').toUpperCase())} · SETUP</small><strong>${esc(guidedChangeLabel(change))}</strong></div><span>${esc(guidedPlanValue(change, 'before'))}</span><b aria-hidden="true">→</b><span class="proposed">${esc(guidedPlanValue(change, 'after'))}</span></article>`,
      )
      .join('');
    const explanation = result.canApply
      ? `This plan expires at ${new Date(result.expiresAt).toLocaleTimeString()}. Provisionarr creates a private recovery backup before writing.`
      : 'This development instance is preview-only. The review is available, but live writes are disabled.';
    return `<header><div><small>REDACTED REVIEW</small><h2>${changes.length} setup ${changes.length === 1 ? 'change' : 'changes'} proposed</h2></div><time>${new Date(result.generatedAt).toLocaleTimeString()}</time></header>${rows}<div class="orchestration-safety"><strong>Nothing has been changed.</strong><span>Paths are limited to the library roots you entered. Service addresses, usernames, passwords, and API keys stay hidden.</span></div><div class="orchestration-apply"><div><strong>${result.canApply ? 'Ready after confirmation.' : 'Preview only.'}</strong><span>${explanation}</span></div><button class="request-button" id="apply-guided-bootstrap" type="button" ${result.canApply ? '' : 'disabled'}>${result.canApply ? 'Apply reviewed setup' : 'Apply locked'}</button></div>`;
  }

  async function reviewGuidedBootstrap() {
    const current = viewGuard();
    guidedValueFields();
    const output = $('#guided-bootstrap-plan'),
      button = $('#guided-qbit-form button[type="submit"]');
    if (!output || !button) return;
    button.disabled = true;
    button.textContent = 'Reviewing…';
    output.innerHTML = '<div class="empty">Checking Sonarr, Radarr, and qBittorrent…</div>';
    try {
      const result = await api('/api/admin/orchestration/bootstrap/plan', {
        method: 'POST',
        body: JSON.stringify({
          sonarrRoot: guidedSetupState.values.sonarrRoot,
          radarrRoot: guidedSetupState.values.radarrRoot,
          qbittorrentUrl: guidedSetupState.values.qbittorrentUrl,
          qbittorrentUsername: guidedSetupState.values.qbittorrentUsername,
          qbittorrentPassword: guidedSetupState.values.qbittorrentPassword,
          sonarrCategory: guidedSetupState.values.sonarrCategory,
          radarrCategory: guidedSetupState.values.radarrCategory,
        }),
      });
      if (!current()) return;
      output.innerHTML = guidedPlanMarkup(result);
      if (result.plan?.isEmpty || !(result.plan?.changes || []).length)
        $('#guided-after-bootstrap').onclick = () => {
          guidedSetupState.step = 4;
          renderGuidedSetup();
        };
      if (result.canApply && result.plan?.changes?.length)
        $('#apply-guided-bootstrap').onclick = () => applyGuidedBootstrap(result.planId);
    } catch (error) {
      output.innerHTML = errorPanel(error.message, '#/guided-setup');
      bindRetry();
    } finally {
      button.disabled = false;
      button.textContent = 'Review qBittorrent setup';
    }
  }

  async function applyGuidedBootstrap(planId) {
    const current = viewGuard();
    if (
      !confirm(
        'Apply the reviewed Sonarr, Radarr, and qBittorrent setup? Provisionarr will test the changes and keep a rollback backup.',
      )
    )
      return;
    const button = $('#apply-guided-bootstrap');
    if (!button) return;
    button.disabled = true;
    button.textContent = 'Applying…';
    try {
      const result = await api(
        `/api/admin/orchestration/bootstrap/plans/${encodeURIComponent(planId)}/apply`,
        { method: 'POST', body: '{}' },
      );
      if (!current()) return;
      guidedSetupState.values.qbittorrentPassword = '';
      guidedSetupState.step = 4;
      showToast(result.message || 'ARR setup applied.');
      await renderGuidedSetup();
    } catch (error) {
      showToast(error.message);
      button.disabled = false;
      button.textContent = 'Try again';
    }
  }

  function bindGuidedStepControls(inventory) {
    const readiness = guidedReadiness(inventory);
    $$('[data-setup-step]').forEach((item) => {
      const activate = () => {
        guidedSetupState.step = Number(item.dataset.setupStep);
        renderGuidedSetup();
      };
      item.onclick = activate;
      item.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        }
      };
    });
    const next = $('#guided-next-step');
    if (next)
      next.onclick = () => {
        guidedSetupState.step = 2;
        renderGuidedSetup();
      };
    const back = $('#guided-back-step');
    if (back)
      back.onclick = () => {
        guidedValueFields();
        guidedSetupState.step = Math.max(1, guidedSetupState.step - 1);
        renderGuidedSetup();
      };
    const paths = $('#guided-paths-form');
    if (paths)
      paths.onsubmit = (event) => {
        event.preventDefault();
        guidedValueFields();
        guidedSetupState.step = 3;
        renderGuidedSetup();
      };
    const qbit = $('#guided-qbit-form');
    if (qbit)
      qbit.onsubmit = (event) => {
        event.preventDefault();
        reviewGuidedBootstrap();
      };
    $$('[data-guided-field]').forEach((field) =>
      field.addEventListener('input', () => {
        guidedSetupState.values[field.dataset.guidedField] = field.value;
      }),
    );
    const refresh = $('#refresh-orchestration');
    if (refresh) refresh.onclick = () => renderGuidedSetup();
    const inventoryRefresh = $('#guided-refresh-inventory');
    if (inventoryRefresh) inventoryRefresh.onclick = () => renderGuidedSetup();
    const fix = $('#guided-fix-step');
    if (fix)
      fix.onclick = () => {
        guidedSetupState.step = guidedFirstIncomplete(readiness);
        renderGuidedSetup();
      };
    const finish = $('#guided-finish-setup');
    if (finish)
      finish.onclick = () => {
        localStorage.setItem(guidedSetupCompletionKey, 'true');
        location.hash = '#/home';
        showToast('Setup walkthrough completed.');
      };
    const prowlarr = $('#prowlarr-links-form');
    if (prowlarr)
      prowlarr.onsubmit = (event) => {
        event.preventDefault();
        reviewProwlarrLinks(event.currentTarget);
      };
  }

  async function renderGuidedSetup() {
    if (!ownerOnly()) return;
    const isCurrent = beginView();
    const modeLabel =
      bootstrap.setupMode === 'managed'
        ? 'Managed stack'
        : bootstrap.setupMode === 'existing'
          ? 'Existing stack'
          : '';
    $('#page').innerHTML =
      `<div class="admin-shell"><div class="admin-main guided-main"><section class="page-heading admin-heading"><div><small>GUIDED ARR SETUP</small><h1>Set up the media stack.</h1><p>Connect Sonarr, Radarr, qBittorrent, and Prowlarr with plain-language steps and a review before every write.</p></div><div class="guided-heading-actions">${modeLabel ? `<span>${esc(modeLabel)}</span><button class="secondary" id="guided-change-mode" type="button">Change setup mode</button>` : ''}<button class="secondary" id="refresh-orchestration" type="button">Refresh</button></div></section><ol id="orchestration-steps" class="orchestration-steps guided-steps" aria-label="Setup progress"><li class="active"><span class="step-number">1</span><span>Connect services</span></li></ol><section id="orchestration-content" class="orchestration-content"><div class="empty">Reading the media stack safely…</div></section></div></div>`;
    $('#refresh-orchestration').onclick = renderGuidedSetup;
    const changeMode = $('#guided-change-mode');
    if (changeMode)
      changeMode.onclick = () => {
        bootstrap.setupMode = '';
        renderGuidedSetup();
      };
    if (!bootstrap.setupMode) {
      $('#orchestration-steps').hidden = true;
      $('#refresh-orchestration').hidden = true;
      $('#orchestration-content').innerHTML = guidedModePicker();
      $$('[data-setup-mode]').forEach(
        (button) => (button.onclick = () => saveGuidedSetupMode(button.dataset.setupMode)),
      );
      return;
    }
    try {
      const inventory = await api('/api/admin/orchestration/inventory');
      if (!isCurrent()) return;
      guidedSetupState.inventory = inventory;
      guidedSetupState.values = guidedDefaultValues(inventory);
      const readiness = guidedReadiness(inventory),
        currentStep = Math.min(5, Math.max(1, Number(guidedSetupState.step) || 1));
      $('#orchestration-steps').innerHTML = guidedStepIndicator(readiness);
      const core =
        currentStep === 1
          ? bootstrap.setupMode === 'managed'
            ? guidedManagedServicesSection(inventory)
            : guidedSetupConnectionSection(inventory)
          : currentStep === 2
            ? guidedPathsSection(inventory)
            : currentStep === 3
              ? guidedQbitSection(inventory)
              : currentStep === 4
                ? guidedProwlarrSection(inventory)
                : guidedVerificationSection(inventory);
      const current = inventory.current || {},
        cards = (inventory.services || [])
          .map((service) => orchestrationServiceCard(service, current[service.id] || {}))
          .join('');
      $('#orchestration-content').innerHTML =
        `<section class="guided-inventory-line"><span>Live inventory checked ${new Date(inventory.checkedAt).toLocaleTimeString()}</span><span>${readiness.ready ? 'All setup checks pass' : 'First incomplete step: ' + esc(guidedSetupSteps[guidedFirstIncomplete(readiness) - 1].label)}</span></section><section class="guided-core-flow">${core}</section><details class="onboarding-secondary"><summary>Media handling and backups</summary><section class="orchestration-intro orchestration-defaults"><div><small>MEDIA HANDLING</small><h2>Keep the ARR defaults understandable</h2><p>These existing settings remain available below the onboarding flow. Review changes before applying them.</p></div></section><form id="orchestration-form"><div class="orchestration-grid">${cards}</div><div class="orchestration-actions"><div><strong>Preview first, every time.</strong><span>Only the allowlisted media-handling settings will be included.</span></div><button class="request-button" id="review-orchestration" type="submit">Review settings</button></div></form><section id="orchestration-plan" class="orchestration-plan"><div class="empty">Your proposed settings will appear here.</div></section><section id="orchestration-backups" class="orchestration-plan"><div class="empty">Loading recovery history…</div></section></details>`;
      $$('[data-connection-service]').forEach(
        (form) =>
          (form.onsubmit = (event) => {
            event.preventDefault();
            saveOrchestrationConnection(form);
          }),
      );
      bindGuidedStepControls(inventory);
      $('#orchestration-form').onsubmit = (event) => {
        event.preventDefault();
        reviewOrchestrationPlan();
      };
      const stackBundleForm = $('#stack-bundle-form');
      if (stackBundleForm)
        stackBundleForm.onsubmit = (event) => {
          event.preventDefault();
          generateStackBundle(event.currentTarget);
        };
      renderOrchestrationBackups();
    } catch (error) {
      if (!isCurrent()) return;
      $('#orchestration-content').innerHTML = errorPanel(error.message, '#/guided-setup');
      bindRetry();
    }
  }

  return { renderGuidedSetup, saveGuidedSetupMode };
})();
