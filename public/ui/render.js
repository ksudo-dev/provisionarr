const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

function progressValue(value) {
  return Math.min(100, Math.max(0, Number(value) || 0));
}

function progressBar(item) {
  const percent = progressValue(item.progress);
  return `<div class="progress" role="progressbar" aria-label="Download progress for ${esc(item.title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>`;
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 3800);
}

function friendlyFailure() {
  return 'Something needs attention. Please contact your system administrator.';
}

function errorPanel(message, retry = '') {
  return `<section class="error-panel"><small>COULDN’T LOAD THIS</small><h2>Let’s try that again.</h2><p>${esc(message)}</p>${retry ? `<button class="secondary" data-retry="${esc(retry)}" type="button">Try again</button>` : ''}</section>`;
}

function bindRetry() {
  $$('[data-retry]').forEach(
    (button) =>
      (button.onclick = () => {
        location.hash = button.dataset.retry;
        route();
      }),
  );
}

function friendlyStatus(status) {
  const value = String(status || '').toLowerCase();
  if (value === 'available') return 'Ready to watch';
  if (value === 'downloading') return 'Getting it ready';
  if (value === 'importing' || value === 'queued') return 'Getting it ready';
  if (value === 'failed' || value === 'error') return 'Needs attention';
  if (value === 'pending_approval') return 'Waiting for approval';
  if (value === 'waiting' || value === 'requested') return 'Requested';
  return 'Requested';
}

const bytes = (value) => {
  let n = Number(value || 0),
    unit = 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  if (!n) return 'Not available';
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${n.toFixed(unit ? 1 : 0)} ${units[unit]}`;
};
const eta = (value) => {
  const seconds = Number(value || 0);
  if (!seconds || seconds > 315360000) return 'Not available';
  const h = Math.floor(seconds / 3600),
    m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m` : '<1m';
};
const metric = (value, suffix = '') => (value == null ? 'Not reported' : `${value}${suffix}`);
