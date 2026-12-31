(() => {
  const find = selector => document.querySelector(selector);
  const launcher = find('#tutorial-start');
  const search = find('#global-search');
  const input = find('#global-query');
  if (!launcher || !search || !input) return;
  let user = null, stage = '', submitted = false, searchHash = '#/search', target = null, problem = false;
  const panel = document.createElement('section');
  panel.id = 'request-tutorial';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Help requesting a title');
  panel.innerHTML = '<div class="tutorial-heading"><strong id="tutorial-progress"></strong><button type="button" id="tutorial-exit" class="secondary">Exit help</button></div><p id="tutorial-instruction" tabindex="-1" aria-live="polite"></p><div class="tutorial-actions"><button type="button" id="tutorial-back" class="secondary">Back</button><button type="button" id="tutorial-next" class="request-button">Next</button><a href="#/help" id="tutorial-more">More help</a></div>';
  document.body.append(panel);
  const instruction = find('#tutorial-instruction'), next = find('#tutorial-next'), back = find('#tutorial-back');
  const order = ['search', 'choose', 'details', 'request', 'confirm', 'done'];

  function highlight(element) {
    if (target === element) return;
    target?.classList.remove('tutorial-target');
    target = element;
    target?.classList.add('tutorial-target');
    target?.scrollIntoView({block: 'center', behavior: 'instant'});
  }

  function stop(restoreFocus = true) {
    stage = '';
    highlight(null);
    panel.hidden = true;
    document.body.classList.remove('tutorial-active');
    document.body.append(panel);
    if (restoreFocus && !launcher.hidden) launcher.focus();
  }

  function render(focus = false) {
    if (!stage) return;
    const dialog = find('#confirm-dialog');
    const inDialog = Boolean(dialog?.open);
    const host = inDialog ? dialog : document.body;
    if (panel.parentElement !== host) host.append(panel);
    panel.classList.toggle('tutorial-in-dialog', inDialog);
    const titlePage = location.hash.startsWith('#/title/') && find('.title-page');
    const results = location.hash.startsWith('#/search') && find('#search-categories .poster');
    if (stage !== 'done') {
      if (inDialog) stage = 'confirm';
      else if (stage === 'confirm') stage = 'request';
      else if (titlePage && (stage === 'choose' || (stage === 'search' && submitted))) stage = 'details';
      else if (stage === 'search' && submitted && results) stage = 'choose';
      else if (!titlePage && ['details', 'request'].includes(stage) && !location.hash.startsWith('#/title/')) stage = 'search';
    }
    const request = find('#request-now');
    const confirm = find('#confirm-action');
    const error = find('#page .error-panel');
    const messages = {
      search: 'Type a movie or show name above. Then choose Search.',
      choose: 'Choose the picture of the movie or show you want.',
      details: 'This page tells you about the title and whether it is available. Choose Next.',
      request: request?.textContent.includes('all seasons') ? 'Choose Request all seasons for the show. You can also choose a single season below.' : 'Choose Request download for this movie.',
      confirm: 'Check the title above. If it is right, choose Request download to send your request.',
      done: 'Your request was sent. You can check its progress on the Requests page.'
    };
    let message = messages[stage];
    if (stage === 'search' && submitted && find('#search-categories .search-empty')) message = 'No match found. Check the spelling and search again.';
    if (stage === 'request' && !request) message = 'This title cannot be requested right now. Check its status above, or search for another title.';
    if (stage === 'confirm' && confirm?.disabled) message = 'Check the message above. You may need to wait, or close this window and choose another title.';
    if (stage !== 'done' && (error || problem)) message = 'That did not work. Check the message on the page, then try again. You can exit help at any time.';
    if (instruction.textContent !== message) instruction.textContent = message;
    find('#tutorial-progress').textContent = `Step ${order.indexOf(stage) + 1} of 6`;
    next.disabled = !['details', 'done'].includes(stage);
    next.textContent = stage === 'done' ? 'Finish' : 'Next';
    back.disabled = stage === 'search' || stage === 'done';
    const selectors = {search: '#global-search', choose: '#search-categories .poster', details: '.title-synopsis', request: request ? '#request-now' : '.title-availability', confirm: '#confirm-action', done: null};
    highlight(selectors[stage] ? find(selectors[stage]) : null);
    if (focus) instruction.focus({preventScroll: true});
  }

  function beginSearch() {
    submitted = true;
    problem = false;
    if (stage) stage = 'search';
  }
  search.addEventListener('submit', event => {
    event.preventDefault();
    if (!user) return;
    const query = input.value.trim();
    if (!query) { input.focus(); return; }
    beginSearch();
    searchHash = `#/search?${new URLSearchParams({query})}`;
    location.hash = searchHash;
    render();
  });
  document.addEventListener('click', event => {
    if (event.target.closest('#go')) beginSearch();
    if (event.target.closest('#request-now, [data-season-request], #confirm-action')) problem = false;
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.id === 'query') beginSearch();
    if (event.key === 'Escape' && stage) stop(false);
  });
  launcher.onclick = () => {
    if (user?.role !== 'user') return;
    stage = 'search'; submitted = false; problem = false;
    panel.hidden = false;
    document.body.classList.add('tutorial-active');
    render(true);
    input.focus();
  };
  next.onclick = () => {
    if (stage === 'done') return stop();
    if (stage === 'details') { stage = 'request'; problem = false; render(true); }
  };
  back.onclick = () => {
    problem = false;
    if (stage === 'confirm') { find('#confirm-dialog').close(); stage = 'request'; }
    else if (stage === 'request') stage = 'details';
    else { stage = 'search'; submitted = false; location.hash = searchHash; }
    render(true);
  };
  find('#tutorial-exit').onclick = () => stop();
  find('#tutorial-more').onclick = () => { find('#confirm-dialog')?.close(); stop(false); };
  find('#confirm-dialog')?.addEventListener('close', () => render());
  const observer = new MutationObserver(() => render());
  for (const element of [find('#page'), find('#confirm-body')]) if (element) observer.observe(element, {childList: true, subtree: true});
  if (find('#confirm-dialog')) observer.observe(find('#confirm-dialog'), {attributes: true, attributeFilter: ['open']});
  window.addEventListener('hashchange', () => {
    problem = false;
    if (location.hash.startsWith('#/search?')) searchHash = location.hash;
    render();
  });
  window.ProvisionarrTutorial = {
    syncUser(value) {
      if (user?.id !== value?.id || value?.role !== 'user') stop(false);
      user = value;
      find('#search-tools').hidden = !user;
      launcher.hidden = user?.role !== 'user';
      if (!user) input.value = '';
    },
    requested() { if (stage) { stage = 'done'; problem = false; render(true); } },
    failed() { if (stage) { problem = true; render(true); } }
  };
})();
