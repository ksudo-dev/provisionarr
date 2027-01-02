(function () {
  'use strict';

  const WINDOWS = [
    ['hourly', 'Past hour'],
    ['twelveHours', 'Past 12 hours'],
    ['twentyFourHours', 'Past 24 hours']
  ];
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const plural = (value, singular, pluralValue = `${singular}s`) => `${value} ${Number(value) === 1 ? singular : pluralValue}`;

  function limitLabel(limit) {
    if (limit === null || limit === undefined) return 'Unlimited';
    if (Number(limit) === 0) return 'Paused';
    return plural(limit, 'item');
  }

  function localDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
  }

  function datetimeLocalValue(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = number => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function quotaWindowMarkup(key, label, policy, usage) {
    const limit = policy?.limit;
    const used = Number(usage?.used || 0);
    const remaining = usage?.remaining;
    const reset = usage?.resetAt ? ` Resets ${localDateTime(usage.resetAt)}.` : '';
    const grants = Number(usage?.grantCovered || 0);
    const details = limit === null || limit === undefined
      ? `${used} used. No limit.`
      : Number(limit) === 0
        ? 'Requests are paused for this window.'
        : `${used} used · ${remaining ?? 0} remaining.${grants ? ` ${plural(grants, 'item')} covered by an allowance.` : ''}${reset}`;
    return `<li><strong>${escapeHtml(label)}</strong><span>${escapeHtml(limitLabel(limit))}</span><small>${escapeHtml(details)}</small></li>`;
  }

  function requesterQuotaMarkup(quota) {
    if (quota?.policy?.ownerExempt) return '';
    const active = quota?.policy?.active || {};
    const activeUsage = quota?.usage?.active || {};
    const activeDetails = active.limit === null || active.limit === undefined
      ? `${Number(activeUsage.used || 0)} active. No active-request limit.`
      : `${Number(activeUsage.used || 0)} active · ${activeUsage.remaining ?? 0} remaining.`;
    return `<section class="request-policy-panel" aria-labelledby="request-policy-heading"><header><small>REQUEST LIMITS</small><h2 id="request-policy-heading">Your request availability</h2><p>One movie or one missing episode counts as one download item. Requests awaiting approval do not consume a rolling allowance.</p></header>${quota?.usage?.trackingStartedAt ? `<p class="request-policy-copy">Usage tracking began ${escapeHtml(localDateTime(quota.usage.trackingStartedAt))}.</p>` : ''}<ul class="request-policy-list"><li><strong>Active requests</strong><span>${escapeHtml(active.limit === null || active.limit === undefined ? 'Unlimited' : plural(active.limit, 'request'))}</span><small>${escapeHtml(activeDetails)}</small></li>${WINDOWS.map(([key, label]) => quotaWindowMarkup(key, label, quota?.policy?.windows?.[key], quota?.usage?.windows?.[key])).join('')}</ul></section>`;
  }

  function allowanceStateMarkup(allowance) {
    if (!allowance) return '';
    const delivery = allowance.delivery?.user;
    const deliveryText = delivery && delivery !== 'not_required' ? ` Notification: ${String(delivery).replaceAll('_', ' ')}.` : '';
    const decision = allowance.state === 'pending' ? 'Your allowance request is waiting for the owner.' : `Allowance request ${String(allowance.state || '').replaceAll('_', ' ')}.`;
    return `<p class="request-policy-message" role="status">${escapeHtml(decision + deliveryText)}</p>`;
  }

  function allowanceFormMarkup(requests, pending) {
    const eligible = (requests || []).filter(request => request.holdReason === 'quota_reached');
    const options = eligible.length
      ? `<label>Waiting request (optional)<select name="requestId"><option value="">No linked request</option>${eligible.map(request => `<option value="${escapeHtml(request.id)}" ${pending?.requestId === request.id ? 'selected' : ''}>${escapeHtml(request.title)}</option>`).join('')}</select></label>`
      : '<p class="request-policy-copy">You can still ask for a temporary allowance without linking a waiting request.</p>';
    return `<section class="request-policy-panel request-policy-allowance" aria-labelledby="allowance-heading"><header><small>NEED A LITTLE MORE?</small><h2 id="allowance-heading">Ask for an allowance</h2><p>The owner reviews this request. It does not approve itself from an email link.</p></header>${allowanceStateMarkup(pending)}<form class="form-grid" data-allowance-form><label>Additional items<input name="requestedItems" type="number" min="1" max="100" required value="${escapeHtml(pending?.requestedItems || 1)}"></label><label>Why do you need it? <span class="sr-only">Maximum 240 characters</span><textarea name="reason" maxlength="240" required>${escapeHtml(pending?.reason || '')}</textarea></label>${options}<button class="request-button" type="submit" ${pending?.state === 'pending' ? 'disabled' : ''}>${pending?.state === 'pending' ? 'Allowance request pending' : 'Ask owner'}</button><p class="request-policy-feedback" role="status" aria-live="polite"></p></form></section>`;
  }

  function requesterMarkup({quota, requests}) {
    if (!quota || quota.policy?.ownerExempt) return '';
    return `${requesterQuotaMarkup(quota)}${allowanceFormMarkup(requests, quota.pendingAllowanceRequest)}`;
  }

  function settingsMarkup(settings) {
    const control = (name, label, value, hint) => `<label>${escapeHtml(label)}<input name="${escapeHtml(name)}" type="number" min="0" max="10000" value="${value === null || value === undefined ? '' : escapeHtml(value)}" placeholder="Unlimited"><small>${escapeHtml(hint)}</small></label>`;
    return `<section class="settings-group request-policy-settings" aria-labelledby="quota-policy-heading"><h2 id="quota-policy-heading">Rolling request limits</h2><p class="settings-copy">Active requests remain a separate cap. Leave a rolling limit blank for unlimited; set it to 0 to pause new requests in that window. One movie or one identified missing episode costs one item.</p><div class="form-grid two">${control('userRequestLimitHourly', 'Items per hour', settings?.userRequestLimitHourly, 'Blank means unlimited.')}${control('userRequestLimit12Hours', 'Items per 12 hours', settings?.userRequestLimit12Hours, 'Blank means unlimited.')}${control('userRequestLimit24Hours', 'Items per 24 hours', settings?.userRequestLimit24Hours, 'Blank means unlimited.')}</div></section>`;
  }

  function quotaOverrideMarkup(user) {
    if (user.role === 'owner') return '';
    const quota = user.quota || {};
    const field = (key, label) => {
      const value = quota[key];
      const inherited = value === undefined || value === 'inherit';
      return `<label>${escapeHtml(label)}<input data-user-quota-value="${escapeHtml(key)}" type="number" min="${key === 'active' ? 1 : 0}" max="${key === 'active' ? 20 : 10000}" value="${inherited || value === null ? '' : escapeHtml(value)}" placeholder="${inherited ? 'Inherit default' : 'Unlimited'}">${key === 'active' ? '<small>1–20 active requests, or blank to inherit.</small>' : `<span class="request-policy-check"><input data-user-quota-unlimited="${escapeHtml(key)}" type="checkbox" ${value === null ? 'checked' : ''}> Unlimited</span>`}</label>`;
    };
    return `<details class="request-policy-user"><summary>Request limits</summary><p>Blank inherits the global policy. “Unlimited” overrides it only for this user.</p><div class="form-grid two">${field('active', 'Active requests')}${field('hourly', 'Per hour')}${field('twelveHours', 'Per 12 hours')}${field('twentyFourHours', 'Per 24 hours')}</div><div class="request-policy-actions"><button class="secondary" data-save-user-quota="${escapeHtml(user.id)}" type="button">Save request limits</button><span data-user-quota-feedback="${escapeHtml(user.id)}" role="status" aria-live="polite"></span></div></details>`;
  }

  function userOverridesMarkup(users) {
    return (users || []).map(quotaOverrideMarkup).join('');
  }

  function deliveryLabel(delivery) {
    return String(delivery || 'not_required').replaceAll('_', ' ');
  }

  function ownerQueueMarkup(requests) {
    if (!requests?.length) return '<div class="empty">No allowance requests need a decision.</div>';
    return requests.map(request => `<article class="request-policy-queue-row" data-allowance-id="${escapeHtml(request.id)}"><header><div><strong>${escapeHtml(request.requester?.displayName || request.requester?.username || 'User')}</strong><span>${escapeHtml(plural(request.requestedItems, 'additional item'))} · ${escapeHtml(request.reason || 'No reason supplied')}</span></div><b class="request-status pending_approval">PENDING</b></header><p class="request-policy-copy">Owner email: ${escapeHtml(deliveryLabel(request.delivery?.owner))}${request.requestId ? ' · Linked waiting request' : ''}</p><form class="form-grid two" data-allowance-decision-form><label>Approve up to ${escapeHtml(request.requestedItems)}<input name="approvedItems" type="number" min="1" max="${escapeHtml(request.requestedItems)}" value="${escapeHtml(request.requestedItems)}" required></label><label>Allowance expires (optional)<input name="expiresAt" type="datetime-local" value="${escapeHtml(datetimeLocalValue(request.expiresAt))}"></label><fieldset class="request-policy-windows"><legend>Apply against</legend>${WINDOWS.map(([key, label]) => `<label><input name="windows" type="checkbox" value="${escapeHtml(key)}" ${request.windows?.includes(key) ? 'checked' : ''}> ${escapeHtml(label)}</label>`).join('')}</fieldset><div class="request-policy-actions"><button class="request-button" data-allowance-decision="approve" type="submit">Approve</button><button class="text-button danger" data-allowance-decision="deny" type="button">Deny</button><span class="request-policy-feedback" role="status" aria-live="polite"></span></div></form></article>`).join('');
  }

  function parseGlobalPolicy(form, data = {}) {
    ['userRequestLimitHourly', 'userRequestLimit12Hours', 'userRequestLimit24Hours'].forEach(name => {
      const raw = form?.elements?.[name]?.value?.trim();
      data[name] = raw === '' ? null : Number(raw);
    });
    return data;
  }

  function parseUserQuota(form) {
    const payload = {};
    ['active', 'hourly', 'twelveHours', 'twentyFourHours'].forEach(key => {
      const unlimited = form.querySelector(`[data-user-quota-unlimited="${key}"]`);
      const input = form.querySelector(`[data-user-quota-value="${key}"]`);
      const raw = input?.value?.trim();
      payload[key] = unlimited?.checked ? null : raw === '' ? 'inherit' : Number(raw);
    });
    return payload;
  }

  function bindRequesterAllowance({container, api, requests, showToast, onChanged}) {
    const form = container?.querySelector?.('[data-allowance-form]');
    if (!form) return;
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const feedback = form.querySelector('.request-policy-feedback');
      const values = Object.fromEntries(new FormData(form));
      const payload = {requestedItems:Number(values.requestedItems), reason:String(values.reason || '').trim()};
      if (values.requestId) payload.requestId = values.requestId;
      button.disabled = true;
      feedback.textContent = 'Sending allowance request…';
      try {
        const result = await api('/api/allowance-requests', {method:'POST', body:JSON.stringify(payload)});
        feedback.textContent = result.deduplicated ? 'Your existing allowance request is still pending.' : 'Allowance request sent to the owner.';
        showToast?.(feedback.textContent);
        await onChanged?.();
      } catch (error) {
        button.disabled = false;
        feedback.textContent = error.message || 'Could not send the allowance request.';
      }
    };
  }

  function bindUserQuotaOverrides({container, api, showToast, onChanged}) {
    container?.querySelectorAll?.('[data-save-user-quota]').forEach(button => {
      button.onclick = async () => {
        const row = button.closest('.request-policy-user');
        const feedback = row?.querySelector(`[data-user-quota-feedback="${button.dataset.saveUserQuota}"]`);
        if ([...row.querySelectorAll('input[type="number"]')].some(input => !input.reportValidity())) return;
        button.disabled = true;
        if (feedback) feedback.textContent = 'Saving…';
        try {
          await api(`/api/admin/users/${encodeURIComponent(button.dataset.saveUserQuota)}/quota`, {method:'PATCH', body:JSON.stringify(parseUserQuota(row))});
          if (feedback) feedback.textContent = 'Request limits saved.';
          showToast?.('Request limits saved.');
          await onChanged?.();
        } catch (error) {
          button.disabled = false;
          if (feedback) feedback.textContent = error.message || 'Could not save request limits.';
        }
      };
    });
  }

  function bindOwnerQueue({container, api, showToast, onChanged}) {
    container?.querySelectorAll?.('[data-allowance-decision-form]').forEach(form => {
      const row = form.closest('[data-allowance-id]');
      const submit = form.querySelector('[data-allowance-decision="approve"]');
      const deny = form.querySelector('[data-allowance-decision="deny"]');
      const decide = async decision => {
        const feedback = form.querySelector('.request-policy-feedback');
        const values = Object.fromEntries(new FormData(form));
        const windows = [...form.querySelectorAll('input[name="windows"]:checked')].map(input => input.value);
        const payload = {decision, approvedItems:Number(values.approvedItems), windows, revision:Number(row.dataset.revision)};
        if (values.expiresAt) payload.expiresAt = new Date(values.expiresAt).toISOString();
        submit.disabled = true;
        deny.disabled = true;
        feedback.textContent = decision === 'approve' ? 'Applying allowance…' : 'Denying allowance…';
        try {
          const result = await api(`/api/admin/allowance-requests/${encodeURIComponent(row.dataset.allowanceId)}/decision`, {method:'POST', body:JSON.stringify(payload)});
          const outcome = result.allowanceRequest.state.replaceAll('_', ' ');
          feedback.textContent = result.dispatch?.attempted && result.dispatch.message
            ? result.dispatch.message
            : `Allowance ${outcome}.`;
          showToast?.(feedback.textContent);
          await onChanged?.();
        } catch (error) {
          submit.disabled = false;
          deny.disabled = false;
          feedback.textContent = error.message || 'Could not decide this allowance request.';
        }
      };
      form.onsubmit = event => { event.preventDefault(); decide('approve'); };
      deny.onclick = () => decide('deny');
    });
  }

  async function renderRequester({api, container, requests, showToast, onChanged}) {
    if (!container) return;
    container.innerHTML = '<div class="empty">Loading request limits…</div>';
    try {
      const quota = await api('/api/quota');
      container.innerHTML = requesterMarkup({quota, requests});
      bindRequesterAllowance({container, api, requests, showToast, onChanged});
    } catch (error) {
      container.innerHTML = `<div class="error-panel"><small>REQUEST LIMITS</small><h2>Couldn’t load availability.</h2><p>${escapeHtml(error.message || 'Try again shortly.')}</p></div>`;
    }
  }

  async function renderOwnerQueue({api, container, showToast, onChanged}) {
    if (!container) return;
    container.innerHTML = '<div class="empty">Loading allowance requests…</div>';
    try {
      const data = await api('/api/admin/allowance-requests?state=pending');
      container.innerHTML = ownerQueueMarkup(data.requests || []);
      (data.requests || []).forEach(request => {
        const row = [...container.querySelectorAll('[data-allowance-id]')].find(item => item.dataset.allowanceId === String(request.id));
        if (row) row.dataset.revision = String(request.revision ?? '');
      });
      bindOwnerQueue({container, api, showToast, onChanged});
      const held=await api('/api/admin/quota/admissions?state=held');
      if(held.admissions?.length){
        const panel=document.createElement('section');panel.className='request-policy-panel';
        panel.innerHTML=`<h3>Requests awaiting reconciliation</h3><p>These attempts still reserve allowance until Sonarr or Radarr confirms their outcome.</p>${held.admissions.map(item=>`<article><strong>${escapeHtml(item.metadata?.title || 'Request')}</strong><p>${escapeHtml(item.user || 'User')} · ${escapeHtml(plural(item.cost,'item'))} · ${escapeHtml(item.state)}</p><button class="secondary" data-reconcile="${escapeHtml(item.id)}" type="button">Check ARR outcome</button><p role="status"></p></article>`).join('')}`;
        container.appendChild(panel);
        panel.querySelectorAll('[data-reconcile]').forEach(button=>button.onclick=async()=>{
          button.disabled=true;
          try{const result=await api(`/api/admin/quota/admissions/${encodeURIComponent(button.dataset.reconcile)}/reconcile`,{method:'POST',body:'{}'});button.nextElementSibling.textContent=result.guidance;}
          catch(error){button.nextElementSibling.textContent=error.message;}
          finally{button.disabled=false;}
        });
      }

    } catch (error) {
      container.innerHTML = `<div class="error-panel"><small>ALLOWANCE QUEUE</small><h2>Couldn’t load requests.</h2><p>${escapeHtml(error.message || 'Try again shortly.')}</p></div>`;
    }
  }

  window.ProvisionarrRequestPolicy = {
    requesterMarkup,
    settingsMarkup,
    userOverridesMarkup,
    ownerQueueMarkup,
    parseGlobalPolicy,
    parseUserQuota,
    addSettingsToPayload: parseGlobalPolicy,
    bindUserQuotaOverrides,
    renderRequester,
    renderOwnerQueue
  };
})();
