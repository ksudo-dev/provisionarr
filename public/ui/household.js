const { renderRequests, renderHelp, renderNotifications } = (() => {
  async function renderRequests() {
    const isCurrent = beginView();
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>YOUR REQUESTS</small><h1>From request to ready.</h1><p>A simple view of what is waiting, downloading, importing, and ready to watch.</p></div><a class="primary" href="#/search">Request something</a></section><section id="request-summary" class="request-summary"></section><section id="request-list" class="request-list"><div class="empty">Loading…</div></section>`;
    if (!bootstrap.authenticated) {
      $('#request-list').innerHTML = loginPanel('Sign in to see your requests.');
      bindLogin();
      return;
    }
    $('#request-summary').insertAdjacentHTML('afterend', '<section id="request-policy"></section>');
    if (bootstrap.ownerAuthenticated)
      $('#request-list').insertAdjacentHTML(
        'beforebegin',
        '<section aria-labelledby="allowance-queue-title"><h2 id="allowance-queue-title">Allowance requests</h2><div id="allowance-queue" class="request-policy-queue"></div></section>',
      );
    try {
      const data = await api('/api/requests');
      if (!isCurrent()) return;
      const summary = data.summary || {};
      $('#request-summary').innerHTML =
        `<article><strong>${esc(summary.active || 0)}</strong><span>Active</span></article><article><strong>${esc(summary.ready || 0)}</strong><span>Ready</span></article><article><strong>${esc(summary.limit ? (summary.remaining ?? 0) : 'Unlimited')}</strong><span>${summary.limit ? 'Requests available' : 'Owner access'}</span></article>${summary.storagePaused ? '<p>New requests may wait because storage is below the administrator’s threshold.</p>' : ''}`;
      $('#request-list').innerHTML = data.requests?.length
        ? data.requests
            .map((item) => {
              const failed = ['failed', 'error'].includes(String(item.displayStatus || '').toLowerCase());
              const pending = item.displayStatus === 'pending_approval' || item.status === 'pending_approval';
              const stage = Math.max(0, Number(item.stage || 0));
              return `<article class="request-row ${failed ? 'needs-attention' : ''}"><div class="request-copy"><strong>${esc(item.title)}${item.requestedSeason ? ` · Season ${esc(item.requestedSeason)}` : ''}</strong><span>${new Date(item.createdAt).toLocaleString()}${bootstrap.ownerAuthenticated && item.service ? ` · ${esc(item.service)}` : ''}${bootstrap.ownerAuthenticated && item.requestedByName ? ` · ${esc(item.requestedByName)}` : ''}</span><div class="request-steps" aria-label="Request progress"><i class="${stage >= 1 ? 'done' : ''}">Requested</i><i class="${stage >= 2 ? 'done' : ''}">Searching</i><i class="${stage >= 3 ? 'done' : ''}">Downloading</i><i class="${stage >= 4 ? 'done' : ''}">Importing</i><i class="${stage >= 5 ? 'done' : ''}">Ready</i></div>${item.progress > 0 && item.progress < 100 ? `${progressBar(item)}` : ''}${failed ? `<p class="request-help">${friendlyFailure()}</p>` : ''}${pending && !bootstrap.ownerAuthenticated ? '<p class="request-help">Storage or your request allotment requires system administrator approval.</p>' : ''}</div><div class="request-row-actions"><b class="request-status ${esc(item.displayStatus || 'requested')}">${esc(friendlyStatus(item.displayStatus))}</b>${pending && bootstrap.ownerAuthenticated ? `<button class="request-button compact-button" data-approve-request="${esc(item.id)}" type="button">Approve quota override</button>` : ''}${pending ? `<button class="text-button" data-cancel-request="${esc(item.id)}" type="button">Cancel request</button>` : ''}</div></article>`;
            })
            .join('')
        : '<div class="empty">No requests yet. Search for something you want to watch.</div>';
      $$('[data-approve-request]').forEach(
        (button) =>
          (button.onclick = async () => {
            if (
              !confirm(
                'Approve this held request with an explicit rolling-limit override? Storage and active-request checks still apply.',
              )
            )
              return;
            button.disabled = true;
            try {
              const result = await api(
                `/api/admin/requests/${encodeURIComponent(button.dataset.approveRequest)}/approve`,
                { method: 'POST', body: '{}' },
              );
              showToast(result.message || 'Request approved.');
              if (isCurrent()) renderRequests();
            } catch (error) {
              button.disabled = false;
              showToast(error.message);
            }
          }),
      );
      $$('[data-cancel-request]').forEach(
        (button) =>
          (button.onclick = async () => {
            if (!confirm('Cancel this waiting request?')) return;
            button.disabled = true;
            try {
              await api(`/api/requests/${encodeURIComponent(button.dataset.cancelRequest)}`, {
                method: 'DELETE',
                body: '{}',
              });
              showToast('Request cancelled.');
              if (isCurrent()) renderRequests();
            } catch (error) {
              button.disabled = false;
              showToast(error.message);
            }
          }),
      );
      await Promise.all([
        window.ProvisionarrRequestPolicy?.renderRequester({
          api,
          container: $('#request-policy'),
          requests: data.requests,
          showToast,
          onChanged: () => isCurrent() && renderRequests(),
        }),
        bootstrap.ownerAuthenticated
          ? window.ProvisionarrRequestPolicy?.renderOwnerQueue({
              api,
              container: $('#allowance-queue'),
              showToast,
              onChanged: () => isCurrent() && renderRequests(),
            })
          : null,
      ]);
    } catch (error) {
      if (!isCurrent()) return;
      $('#request-list').innerHTML = errorPanel(error.message, '#/requests');
      bindRetry();
    }
  }

  function renderHelp() {
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>HELP &amp; CONTACT</small><h1>Using Provisionarr</h1><p>Find something to watch, request what is missing, and follow its progress.</p></div></section><div class="help-grid"><section class="settings-group"><h2>Find and request a title</h2><ol><li>Use <a href="#/search">Discover search</a> to search movies and TV together. Use the type filter if you want to narrow the results.</li><li>Open a title to see its details and availability. For a show, choose a season or All seasons. All seasons covers regular seasons and shows the eligible episode total before confirmation; specials remain separate.</li><li>Review the request before confirming it. Check <a href="#/requests">Requests</a> for progress instead of submitting it repeatedly.</li><li>When it is ready, watch it in Emby. <a href="#/library">Library</a> shows titles already in Emby.</li></ol></section><section class="settings-group"><h2>Limits and extra allowance</h2><p>One movie counts as one item. Each missing episode in a requested season counts as one item. A season can therefore use several items.</p><p>Your Requests page shows your limits for the past hour, 12 hours, and 24 hours. These are rolling windows, not midnight resets. Active requests have a separate cap.</p><p>If you need extra allowance, use <strong>Ask for an allowance</strong> on Requests and add a short reason. The administrator receives the request and may approve all, part, or none of it. Approval does not guarantee a download is available or override a storage hold.</p></section><section class="settings-group"><h2>Updates and appearance</h2><p>Use <a href="#/notifications">Notifications</a> for request updates. Check your email address and notification preference in <a href="#/account">Account</a>.</p><p>Download emails concern your own requests initiated through Provisionarr. Downloads initiated elsewhere do not subscribe you to updates. The administrator separately receives failure and service alerts.</p><p>Use <strong>Appearance</strong> at the top of the sidebar to choose your palette, sidebar layout, density, and poster size. These preferences belong to your account and follow you when you sign in again.</p></section><section class="settings-group"><h2>When to contact the administrator</h2><p><strong>Text the system administrator using the number you already have.</strong></p><ul><li>Contact them if you cannot sign in, a request reports a failure, the wrong title or season arrived, playback fails, or a page keeps showing an error.</li><li>Include the title, season or episode if relevant, what you tried, the approximate time, and the exact error. A screenshot helps; keep passwords and other people's information out of it.</li><li>Queued, searching, importing, or waiting for approval can be normal. Check Requests first. Use the allowance form for extra quota instead of making duplicate requests.</li><li>If progress seems stuck or you are unsure what a message means, send the request details. Availability depends on the connected services; there is no guaranteed completion time.</li></ul></section></div>`;
  }

  async function renderNotifications() {
    const isCurrent = beginView();
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>NOTIFICATIONS</small><h1>Stay in the loop.</h1><p id="notification-status" role="status"></p></div><button class="secondary" id="mark-notifications-read" type="button" disabled>Mark all read</button></section><section id="notification-list" class="notification-list"><div class="empty">Loading notifications…</div></section>`;
    if (!bootstrap.authenticated) {
      $('#notification-list').innerHTML = loginPanel('Sign in to see your notifications.');
      bindLogin();
      return;
    }
    const markAll = $('#mark-notifications-read');
    const status = $('#notification-status');
    function updateCount(unread) {
      refreshNotificationCount(unread);
      markAll.disabled = unread === 0;
      status.textContent = unread ? `${unread} unread` : 'All notifications read.';
    }
    try {
      const data = await api('/api/notifications?limit=100');
      if (!isCurrent()) return;
      updateCount(data.unread);
      $('#notification-list').innerHTML = data.notifications?.length
        ? data.notifications
            .map(
              (item) =>
                `<a class="notification-row ${item.read ? 'read' : 'unread'}" href="${esc(item.href || '#/requests')}" data-notification-id="${esc(item.id)}">
                  <i class="notification-dot ${esc(item.type || 'update')}" aria-hidden="true" ${item.read ? 'hidden' : ''}></i>
                  <span><strong>${esc(item.title)}</strong><small>${esc(item.message)}</small><small><b class="notification-state">${item.read ? 'Read' : 'Unread'}</b> · <time>${new Date(item.createdAt).toLocaleString()}</time></small></span>
                </a>`,
            )
            .join('')
        : '<div class="empty">You’re all caught up.</div>';
      markAll.onclick = async () => {
        markAll.disabled = true;
        status.textContent = 'Marking all read…';
        try {
          const result = await api('/api/notifications/read', {
            method: 'POST',
            body: JSON.stringify({ all: true }),
          });
          if (!isCurrent()) return refreshNotificationCount();
          for (const row of $$('.notification-row.unread')) {
            row.classList.replace('unread', 'read');
            row.querySelector('.notification-dot').hidden = true;
            row.querySelector('.notification-state').textContent = 'Read';
          }
          updateCount(result.unread);
        } catch (error) {
          if (!isCurrent()) return;
          markAll.disabled = false;
          status.textContent = error.message;
        }
      };
      for (const link of $$('[data-notification-id]')) {
        link.onclick = async () => {
          if (!link.classList.contains('unread')) return;
          try {
            await api('/api/notifications/read', {
              method: 'POST',
              body: JSON.stringify({ ids: [link.dataset.notificationId] }),
            });
            await refreshNotificationCount();
          } catch {
            showToast('Could not mark the notification read.');
          }
        };
      }
    } catch (error) {
      if (!isCurrent()) return;
      $('#notification-list').innerHTML = errorPanel(error.message, '#/notifications');
      bindRetry();
    }
  }

  return { renderRequests, renderHelp, renderNotifications };
})();
