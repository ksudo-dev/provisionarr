$('#sign-out').onclick = logout;
function closeNavigation() {
  const button = $('#mobile-menu');
  button.textContent = 'Menu';
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute(
    'aria-label',
    `Open navigation menu; current section ${button.dataset.section || 'Discover'}`,
  );
  $('#primary-nav').classList.remove('open');
}
$('#mobile-menu').onclick = () => {
  const button = $('#mobile-menu'),
    expanded = button.getAttribute('aria-expanded') === 'true';
  if (expanded) {
    closeNavigation();
    return;
  }
  button.textContent = 'Close';
  button.setAttribute('aria-expanded', 'true');
  button.setAttribute(
    'aria-label',
    `Close navigation menu; current section ${button.dataset.section || 'Discover'}`,
  );
  $('#primary-nav').classList.add('open');
};
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('#primary-nav').classList.contains('open')) {
    closeNavigation();
    $('#mobile-menu').focus();
  }
});
document.addEventListener('click', (event) => {
  const menu = $('#primary-nav'),
    button = $('#mobile-menu');
  if (menu.classList.contains('open') && !menu.contains(event.target) && !button.contains(event.target))
    closeNavigation();
});
$('#close-details').onclick = () => $('#details').close();
$('#close-confirm').onclick = () => $('#confirm-dialog').close();
$$('#primary-nav a').forEach((link) => link.addEventListener('click', closeNavigation));
window.addEventListener('hashchange', route);

(async () => {
  try {
    await loadBootstrap();
  } catch (error) {
    $('#page').innerHTML =
      `<section class="page-heading"><div><small>CONNECTION ISSUE</small><h1>Provisionarr is temporarily unavailable</h1><p>${esc(error.message)}</p></div></section><section class="auth-card"><button class="request-button" id="retry-startup" type="button">Try again</button></section>`;
    $('#retry-startup').onclick = () => location.reload();
    showToast(error.message);
    return;
  }
  await route();
  loadHealth();
  setInterval(loadHealth, 60000);
})();
