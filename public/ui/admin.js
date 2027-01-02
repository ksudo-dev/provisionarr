const { renderAdmin, directDownloadAction, renderDownloads, renderLogs, renderActivity, renderStatus } =
  (() => {
    async function renderAdmin() {
      if (!ownerOnly()) return;
      const isCurrent = beginView();
      $('#page').innerHTML =
        `<div class="admin-shell"><div class="admin-main"><section class="page-heading operations-heading"><h1>Administration</h1><button class="secondary" id="admin-refresh" type="button">Refresh</button></section><section id="admin-summary" class="admin-summary"><div class="empty">Checking services…</div></section></div></div>`;
      $('#admin-refresh').onclick = renderAdmin;
      try {
        const overview = await api('/api/admin/overview');
        if (!isCurrent()) return;
        const serviceCards = (overview.services || [])
          .map(
            (service) =>
              `<article class="service-pill"><i class="status-light ${service.ok ? 'good' : ''}"></i><div><strong>${esc(service.label)}</strong><span>${service.ok ? 'Connected' : 'Unavailable'}${service.version ? ` · ${esc(service.version)}` : ''}</span></div></article>`,
          )
          .join('');
        const alerts = alertList(overview);
        const downloads = (overview.downloads?.rows || []).length
          ? overview.downloads.rows
              .map(
                (item) =>
                  `<article class="mini-download"><div><strong>${esc(item.title)}</strong><span>${esc(item.service)} · ${esc(stateLabel(item.state))}</span></div>${progressBar(item)}<b>${progressValue(item.progress)}%</b></article>`,
              )
              .join('')
          : '<div class="empty compact-empty">Nothing is downloading right now.</div>';
        $('#admin-summary').innerHTML =
          `<div class="admin-metrics"><article><strong>${esc(overview.library.total)}</strong><span>Library titles</span></article><article><strong>${esc(overview.requestCounts.pending_approval || 0)}</strong><span>Awaiting approval</span></article><article><strong>${esc(overview.downloads?.active || 0)}</strong><span>Active downloads</span></article><article><strong>${esc(metric(overview.storage.freeGb, ' GB'))}</strong><span>Storage free</span></article></div><div class="admin-grid"><section class="admin-panel attention-panel"><header><div><h2>Alerts</h2></div><a href="#/status">View all</a></header>${alerts}</section><section class="admin-panel"><header><div><small>LIVE</small><h2>Downloads</h2></div><a href="#/downloads">Manage</a></header>${downloads}</section><section class="admin-panel storage-panel"><header><div><small>CAPACITY</small><h2>Storage</h2></div><span>${esc(metric(overview.storage.usedPercent, '% used'))}</span></header><div class="storage-ring" style="--used:${Number(overview.storage.usedPercent || 0)}"><strong>${esc(metric(overview.storage.freeGb, ' GB'))}</strong><span>free</span></div><p>${overview.storage.low ? 'Requests are being held at the configured safety threshold.' : 'Storage is above the configured safety threshold.'}</p><a class="secondary" href="#/settings?section=general">Adjust threshold</a></section><section class="admin-panel"><header><div><small>CONNECTIONS</small><h2>Services</h2></div><a href="#/status">Details</a></header><div class="service-grid">${serviceCards}</div></section></div>`;
        bindQueue($('#admin-summary'), renderAdmin);
      } catch (error) {
        if (!isCurrent()) return;
        $('#admin-summary').innerHTML = errorPanel(error.message, '#/admin');
        bindRetry();
      }
    }

    function stateLabel(state) {
      return (
        {
          importPending: 'Waiting for import',
          importBlocked: 'Import blocked',
          importing: 'Importing',
          warning: 'Review needed',
          failed: 'Failed',
          paused: 'Paused',
          checking: 'Checking',
          queued: 'Queued',
          stalled: 'Stalled',
          downloading: 'Downloading',
          seeding: 'Seeding',
        }[state] ||
        state ||
        'Unknown'
      );
    }
    function controls(item, readOnly) {
      const button = (action, label) =>
        `<button class="queue-action ${action === 'delete' ? 'danger' : ''}" data-action="${action}" data-id="${esc(item.id)}" type="button" ${readOnly ? 'disabled' : ''}>${label}</button>`;
      return `<div class="queue-actions">${item.canRecheck !== false ? button('recheck', 'Recheck') : ''}${item.canReplace ? button('refetch', 'Remove &amp; search for replacement') : ''}${item.canDelete ? button('delete', 'Delete') : ''}</div>`;
    }
    const readOnlyHint =
      '<p class="read-only-note">Read-only queue. Download changes are disabled on this instance.</p>';
    function alertList(data) {
      const alerts = data.alerts || [];
      if (!alerts.length) return '<div class="all-clear">No open alerts.</div>';
      const queue = alerts.filter((a) => a.downloadId);
      const services = alerts.filter((a) => !a.downloadId);
      const group = (name, items) =>
        items.length
          ? `<section class="issue-group"><h3>${name} · ${items.length}</h3>${items
              .map(
                (item) => `
 <article class="issue" data-level="${esc(item.level)}">
 <div><strong>${esc(item.service)}${item.state ? ` · ${esc(stateLabel(item.state))}` : ''}</strong>
 ${item.title ? `<div class="issue-title">${esc(item.title)}</div>` : ''}
 <p>${esc(item.message)}</p></div>
 ${item.controls ? controls(item.controls, data.readOnly) : ''}
 </article>`,
              )
              .join('')}</section>`
          : '';
      return (
        (data.readOnly && queue.length ? readOnlyHint : '') +
        group('Downloads', queue) +
        group('Services and storage', services)
      );
    }
    function bindQueue(container, refresh) {
      container.onclick = async (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button || button.disabled || container.dataset.pending) return;
        container.dataset.pending = 'true';
        const buttons = [...container.querySelectorAll('button[data-action]:enabled')];
        buttons.forEach((b) => {
          b.disabled = true;
        });
        try {
          await directDownloadAction(button.dataset.id, button.dataset.action, refresh);
        } finally {
          buttons.forEach((b) => {
            b.disabled = false;
          });
          delete container.dataset.pending;
        }
      };
    }
    async function directDownloadAction(id, action, refresh = renderDownloads) {
      const current = viewGuard();
      try {
        let result;
        if (action === 'refetch' || action === 'delete') {
          const { proposal } = await api('/api/proposals', {
            method: 'POST',
            body: JSON.stringify({ downloadId: id, action }),
          });
          if (!current() || !confirm(proposal.warning)) {
            await api(`/api/proposals/${encodeURIComponent(proposal.id)}/cancel`, {
              method: 'POST',
              body: '{}',
            });
            return;
          }
          result = await api(`/api/proposals/${encodeURIComponent(proposal.id)}/confirm`, {
            method: 'POST',
            body: '{}',
          });
        } else {
          result = await api(`/api/downloads/${encodeURIComponent(id)}/recheck`, {
            method: 'POST',
            body: '{}',
          });
        }
        if (!current()) return;
        showToast(result.message);
        refreshAfter(current, refresh, 600);
      } catch (error) {
        if (current()) showToast(error.message);
      }
    }
    function downloadRow(item, readOnly) {
      const meta = [`${progressValue(item.progress)}%`];
      if (item.state === 'downloading' && item.speed > 0) meta.push(`${bytes(item.speed)}/s`);
      if (item.eta > 0) meta.push(`${eta(item.eta)} left`);
      if (item.amountLeft > 0) meta.push(`${bytes(item.amountLeft)} remaining`);
      return `<article class="download-row ${item.unsafeRejected ? 'unsafe-row' : ''}" data-download="${esc(item.id)}">
 <div class="download-main">
 <div class="queue-caption"><span>${esc(item.service)}</span><strong data-state="${esc(item.state)}">${esc(stateLabel(item.state))}</strong></div>
 <div class="queue-title">${esc(item.title)}</div>
 ${progressBar(item)}<div class="download-meta">${esc(meta.join(' · '))}</div>
 ${item.error ? `<p class="download-error">${esc(item.error)}</p>` : ''}
 ${item.unsafeRejected ? '<p class="unsafe-policy">Potentially unsafe release. Do not open its files.</p>' : ''}
 </div>${controls(item, readOnly)}</article>`;
    }
    async function renderDownloads() {
      if (!ownerOnly()) return;
      const isCurrent = beginView();
      $('#page').innerHTML =
        `<section class="page-heading operations-heading"><h1>Downloads</h1><button class="secondary" id="refresh-downloads" type="button">Refresh</button></section>
 <section class="download-toolbar"><span id="download-count"></span><span id="download-updated">Checking…</span></section>
 <div id="download-notice" role="status"></div><section id="download-list" class="download-list"><div class="empty">Loading downloads…</div></section>`;
      const list = $('#download-list'),
        update = $('#download-updated'),
        button = $('#refresh-downloads');
      let loaded = false,
        loading = false;
      function renderRows(data) {
        const rows = data.rows || [];
        const empty = '<div class="empty">No downloads in the connected queues.</div>';
        if (!loaded || !rows.length || !list.querySelector('[data-download]')) {
          list.innerHTML = rows.length ? rows.map((row) => downloadRow(row, data.readOnly)).join('') : empty;
          return;
        }
        const previous = new Map(
          [...list.querySelectorAll('[data-download]')].map((node) => [node.dataset.download, node]),
        );
        const template = document.createElement('template');
        let cursor = list.firstElementChild;
        for (const row of rows) {
          template.innerHTML = downloadRow(row, data.readOnly);
          const next = template.content.firstElementChild;
          const old = previous.get(row.id);
          const element = old || next;
          if (old) {
            previous.delete(row.id);
            for (const selector of ['.download-main', '.queue-actions']) {
              const part = old.querySelector(selector),
                replacement = next.querySelector(selector);
              if (!part.isEqualNode(replacement)) part.replaceWith(replacement);
            }
            old.className = next.className;
          }
          if (element !== cursor) list.insertBefore(element, cursor);
          cursor = element.nextElementSibling;
        }
        for (const node of previous.values()) node.remove();
      }
      async function refresh() {
        if (!isCurrent() || loading) return;
        if (list.dataset.pending) {
          refreshAfter(isCurrent, refresh, 1000);
          return;
        }
        loading = true;
        button.disabled = true;
        try {
          const data = await api('/api/downloads');
          if (!isCurrent() || list.dataset.pending) return;
          const count = data.rows?.length || 0;
          $('#download-count').textContent = `${count} in queue`;
          update.textContent = `Updated ${new Date(data.checkedAt).toLocaleTimeString()}`;
          const unavailable = [
            ...(data.unavailable || []),
            ...(data.connected === false ? ['qBittorrent'] : []),
          ];
          $('#download-notice').innerHTML =
            (data.readOnly ? readOnlyHint : '') +
            (unavailable.length
              ? `<p class="download-error">Unavailable: ${esc(unavailable.join(', '))}. Queue may be incomplete.</p>`
              : '');
          renderRows(data);
          loaded = true;
        } catch (error) {
          if (!isCurrent()) return;
          update.textContent = loaded ? 'Refresh failed. Showing previous results.' : 'Could not load queue.';
          if (!loaded) list.innerHTML = `<div class="empty">${esc(error.message)}</div>`;
        } finally {
          loading = false;
          button.disabled = false;
          refreshAfter(isCurrent, refresh, 15000);
        }
      }
      button.onclick = refresh;
      bindQueue(list, refresh);
      await refresh();
    }

    function auditLabel(action) {
      return (
        {
          login: 'Signed in',
          login_failed: 'Failed sign-in',
          logout: 'Signed out',
          owner_setup: 'Administrator account created',
          settings_updated: 'Settings changed',
          user_created: 'User added',
          user_deleted: 'User removed',
          user_emby_mapping_updated: 'Emby profile link changed',
          account_updated: 'Account updated',
          password_changed: 'Password changed',
          user_password_reset: 'User password reset',
          request_confirmed: 'Request confirmed',
          request_held: 'Request held for approval',
          pending_request_approved: 'Waiting request approved',
          pending_request_cancelled: 'Waiting request cancelled',
          proposal_cancelled: 'Confirmation cancelled',
          download_recheck: 'Download recheck started',
          release_rejection_confirmed: 'Release replacement confirmed',
          release_deletion_confirmed: 'Download deletion confirmed',
          release_deleted: 'Download deleted',
          release_removed_search_unconfirmed: 'Release removed, replacement search unconfirmed',
          release_rejected: 'Release removed and replacement started',
          notification_test_sent: 'Test email sent',
          orchestration_connection_saved: 'ARR service connection saved',
          stack_bundle_generated: 'Stack bundle generated',
          orchestration_applied: 'Guided ARR settings applied',
          orchestration_apply_failed: 'Guided ARR settings failed',
          orchestration_rolled_back: 'ARR settings backup restored',
          orchestration_rollback_failed: 'ARR settings rollback failed',
        }[action] || String(action || 'System event').replaceAll('_', ' ')
      );
    }

    function auditDescription(entry) {
      const details = [];
      if (entry.title) details.push(entry.title);
      if (entry.service) details.push(entry.service);
      if (entry.targetUser) details.push(`User: ${entry.targetUser}`);
      if (entry.reason) details.push(`Reason: ${String(entry.reason).replaceAll('_', ' ')}`);
      if (entry.linked !== null && entry.linked !== undefined)
        details.push(entry.linked ? 'Profile linked' : 'Profile unlinked');
      if (entry.fields?.length) details.push(`Changed: ${entry.fields.join(', ')}`);
      if (entry.unsafeRejected) details.push('Blocked unsafe content');
      return details.join(' · ') || 'No additional details';
    }

    async function renderLogs() {
      if (!ownerOnly()) return;
      const isCurrent = beginView();
      $('#page').innerHTML =
        `<section class="page-heading"><div><small>SYSTEM ADMINISTRATOR</small><h1>Audit log</h1><p>See who acted, when it happened, and which service changed. Passwords and service keys stay hidden.</p></div><button class="secondary" id="refresh-logs" type="button">Refresh</button></section><div class="log-toolbar"><label for="log-filter">Find an event</label><input id="log-filter" type="search" placeholder="Search event, user, title, or service"><span id="log-count" aria-live="polite"></span></div><section id="log-list" class="log-list"><div class="empty">Loading audit records…</div></section>`;
      $('#refresh-logs').onclick = renderLogs;
      try {
        const data = await api('/api/admin/logs?limit=150');
        if (!isCurrent()) return;
        const entries = data.entries || [],
          draw = (filter) => {
            const wanted = String(filter || '').toLowerCase(),
              visible = entries.filter(
                (entry) =>
                  !wanted ||
                  JSON.stringify(entry).toLowerCase().includes(wanted) ||
                  auditLabel(entry.action).toLowerCase().includes(wanted),
              );
            $('#log-count').textContent = `${visible.length} of ${entries.length} events`;
            $('#log-list').innerHTML = visible.length
              ? visible
                  .map(
                    (entry) =>
                      `<article class="log-row"><div class="log-event"><strong>${esc(auditLabel(entry.action))}</strong><span>${esc(auditDescription(entry))}</span></div><div class="log-actor"><strong>${esc(entry.actor || 'System')}</strong><span>${esc(entry.source || 'Local service')}</span></div><time datetime="${esc(entry.at)}">${new Date(entry.at).toLocaleString()}</time></article>`,
                  )
                  .join('')
              : '<div class="empty">No matching audit events.</div>';
          };
        draw('');
        $('#log-filter').oninput = (event) => draw(event.currentTarget.value);
      } catch (error) {
        if (!isCurrent()) return;
        $('#log-list').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
      }
    }

    async function renderActivity() {
      if (!ownerOnly()) return;
      const isCurrent = beginView();
      $('#page').innerHTML =
        `<section class="page-heading"><div><small>ADMIN OPERATIONS</small><h1>Activity</h1><p>Detailed history of requests, downloads, and imports.</p></div></section><section id="activity-list" class="activity-list"><div class="empty">Loading…</div></section>`;
      try {
        const data = await api('/api/activity');
        if (!isCurrent()) return;
        $('#activity-list').innerHTML = data.events?.length
          ? data.events
              .map(
                (item) =>
                  `<article class="activity-row"><i class="activity-dot ${item.status === 'available' ? 'good' : ''}"></i><div><strong>${esc(item.title)}</strong><span>${esc(item.service)} · ${esc(item.event.replace('downloadFolderImported', 'Imported'))}${item.quality ? ` · ${esc(item.quality)}` : ''}</span></div><time>${new Date(item.date).toLocaleString()}</time></article>`,
              )
              .join('')
          : '<div class="empty">No activity yet.</div>';
      } catch (error) {
        if (!isCurrent()) return;
        $('#activity-list').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
      }
    }

    async function renderStatus() {
      if (!ownerOnly()) return;
      const isCurrent = beginView();
      $('#page').innerHTML =
        `<section class="page-heading operations-heading"><h1>System status</h1><button class="secondary" id="refresh-status" type="button">Refresh</button></section><section id="status-cards" class="status-cards"><div class="empty">Checking…</div></section><section class="section"><div class="section-title"><h2>Alerts</h2></div><div id="status-alerts" class="admin-panel"><div class="empty">Checking…</div></div></section><section class="section"><div class="section-title"><h2>Provisionarr diagnostics</h2></div><div id="diagnostics" class="status-cards"><div class="empty">Checking…</div></div></section>`;
      $('#refresh-status').onclick = renderStatus;
      try {
        const [health, integration, diagnostics] = await Promise.all([
          api('/api/health?controls=1'),
          api('/api/integration'),
          api('/api/admin/diagnostics'),
        ]);
        if (!isCurrent()) return;
        $('#status-cards').innerHTML = [
          ...integration.services.map(
            (service) =>
              `<article class="status-card"><div class="status-card-top"><strong>${esc(service.label)}</strong><i class="status-light ${service.ok ? 'good' : ''}"></i></div><span>${service.ok ? 'Connected' : 'Unavailable'}${service.version ? ` · v${esc(service.version)}` : ''}</span></article>`,
          ),
          `<article class="status-card"><div class="status-card-top"><strong>Media disk</strong><i class="status-light ${health.disk.low ? '' : 'good'}"></i></div><span>${esc(health.disk.error || `${health.disk.freeGb} GB free (${health.disk.freePercent}%)`)}</span></article>`,
        ].join('');
        $('#status-alerts').innerHTML = alertList(health);
        bindQueue($('#status-alerts'), renderStatus);
        $('#diagnostics').innerHTML =
          `<article class="status-card"><div class="status-card-top"><strong>Provisionarr</strong><i class="status-light good"></i></div><span>v${esc(diagnostics.version)} · ${esc(diagnostics.platform)}</span><small>Running ${Math.floor(Number(diagnostics.uptimeSeconds || 0) / 60)} minutes</small></article><article class="status-card"><div class="status-card-top"><strong>Memory</strong><i class="status-light good"></i></div><span>${bytes(diagnostics.memory.rss)} resident</span><small>${bytes(diagnostics.memory.heapUsed)} JavaScript heap</small></article><article class="status-card"><div class="status-card-top"><strong>Runtime state</strong><i class="status-light good"></i></div><span>${esc(diagnostics.state.sessions)} active sessions</span><small>${esc(diagnostics.state.pendingConfirmations)} pending confirmations</small></article>`;
      } catch (error) {
        if (!isCurrent()) return;
        $('#status-cards').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
      }
    }

    return { renderAdmin, directDownloadAction, renderDownloads, renderLogs, renderActivity, renderStatus };
  })();
