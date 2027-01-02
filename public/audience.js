(() => {
  const $ = id => document.getElementById(id);
  let page = 1;
  let loaded = false;
  let requestVersion = 0;
  let searchTimer;

  async function api(path, options = {}) {
    const response = await fetch(`/api/inbox/${path}`, {
      cache: 'no-store', ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('mh_token') || ''}` },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }
  function error(value) {
    $('message').textContent = value;
    $('message').hidden = !value;
  }
  function userRow(user, latestBuild) {
    const row = document.createElement('div'); row.className = 'user-row';
    const icon = document.createElement('div'); icon.className = 'user-avatar'; icon.textContent = user.username?.slice(-2) || 'MH';
    const details = document.createElement('div'); details.className = 'user-details';
    const name = document.createElement('strong'); name.textContent = user.username;
    const seen = document.createElement('span'); seen.textContent = `Seen ${new Date(user.lastSeenAt).toLocaleString()}`;
    details.append(name, seen);
    const version = document.createElement('div'); version.className = 'user-version';
    const number = document.createElement('strong'); number.textContent = `${user.versionName} (${user.buildNumber})`;
    const badge = document.createElement('small');
    const status = user.distribution === 'debug' ? 'Debug' : user.buildNumber >= latestBuild ? 'Latest' : 'Older';
    badge.className = status === 'Latest' ? 'current' : status.toLowerCase();
    badge.textContent = status; version.append(number, badge);
    const send = document.createElement('button'); send.type = 'button'; send.className = 'page-button'; send.textContent = 'Message';
    send.addEventListener('click', () => {
      $('message-audience').value = 'device';
      $('message-recipient-id').value = user.installationId;
      $('message-recipient').value = user.username;
      updateAudience();
      document.querySelector('.compose-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('message-title').focus();
    });
    row.append(icon, details, version, send);
    return row;
  }
  async function loadUsers() {
    const version = ++requestVersion;
    const params = new URLSearchParams({ page: String(page), filter: $('user-filter').value });
    const query = $('user-search').value.trim(); if (query) params.set('q', query);
    $('audience-count').textContent = 'Loading…';
    try {
      const data = await api(`users?${params}`);
      if (version !== requestVersion) return;
      const fragment = document.createDocumentFragment();
      for (const user of data.users) fragment.append(userRow(user, data.latestBuild));
      $('user-list').replaceChildren(fragment);
      $('user-empty').hidden = data.users.length > 0;
      $('audience-count').textContent = `${data.total} ${data.total === 1 ? 'device' : 'devices'}`;
      $('user-page-label').textContent = `Page ${data.page} of ${data.totalPages}`;
      $('user-prev').disabled = page <= 1;
      $('user-next').disabled = page >= data.totalPages;
      error('');
    } catch (cause) { if (version === requestVersion) { $('audience-count').textContent = 'Unavailable'; error(cause.message); } }
  }
  async function loadMessages() {
    try {
      const data = await api('messages');
      const root = $('message-history'); root.replaceChildren();
      if (!data.messages.length) { root.textContent = 'No messages sent yet.'; return; }
      for (const item of data.messages) {
        const row = document.createElement('div'); row.className = 'history-row';
        const summary = document.createElement('div');
        const title = document.createElement('strong'); title.textContent = item.title;
        const body = document.createElement('span'); body.textContent = item.message;
        summary.append(title, body);
        const meta = document.createElement('small');
        meta.textContent = `${item.audience} · ${item.estimatedRecipients} eligible · ${new Date(item.createdAt).toLocaleString()}`;
        row.append(summary, meta); root.append(row);
      }
    } catch (cause) { error(cause.message); }
  }
  async function loadVersion() {
    try {
      const { version } = await api('version');
      $('release-build').value = version.buildNumber || '';
      $('release-name').value = version.versionName || '';
      $('release-version-feedback').textContent = version.source === 'admin'
        ? 'Current Play Store version set by admin.'
        : 'Using highest observed release build until you set the Play Store version.';
    } catch (cause) { $('release-version-feedback').textContent = cause.message; }
  }
  function updateAudience() { $('recipient-wrap').hidden = $('message-audience').value !== 'device'; }
  function updateAction() { $('message-movie-wrap').hidden = $('message-action').value !== 'movie'; }
  $('user-search').addEventListener('input', () => {
    clearTimeout(searchTimer); searchTimer = setTimeout(() => { page = 1; loadUsers(); }, 250);
  });
  $('user-filter').addEventListener('change', () => { page = 1; loadUsers(); });
  $('user-prev').addEventListener('click', () => { if (page > 1) { page--; loadUsers(); } });
  $('user-next').addEventListener('click', () => { page++; loadUsers(); });
  $('release-version-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('version', { method: 'POST', body: JSON.stringify({
        buildNumber: Number($('release-build').value), versionName: $('release-name').value.trim(),
      }) });
      $('release-version-feedback').textContent = 'Current Play Store version saved.';
      await loadUsers();
    } catch (cause) { $('release-version-feedback').textContent = cause.message; }
  });
  $('message-audience').addEventListener('change', updateAudience);
  $('message-action').addEventListener('change', updateAction);
  $('message-form').addEventListener('submit', async event => {
    event.preventDefault();
    const audience = $('message-audience').value;
    const installationId = $('message-recipient-id').value;
    if (audience === 'device' && !installationId) { $('message-feedback').textContent = 'Select a user from the list first.'; return; }
    let action = $('message-action').value;
    if (action === 'movie') {
      const movieId = $('message-movie-id').value.trim();
      if (!/^movie_[A-Za-z0-9_-]{1,80}$/.test(movieId)) { $('message-feedback').textContent = 'Enter a valid movie ID.'; return; }
      action = `movie:${movieId}`;
    }
    const button = $('message-send'); button.disabled = true; button.textContent = 'Sending…';
    try {
      const data = await api('send', { method: 'POST', body: JSON.stringify({
        audience, installationId, title: $('message-title').value.trim(),
        message: $('message-body').value.trim(), action,
      }) });
      $('message-feedback').textContent = `Message queued for ${data.message.estimatedRecipients} eligible ${data.message.estimatedRecipients === 1 ? 'device' : 'devices'}.`;
      $('message-title').value = ''; $('message-body').value = '';
      await loadMessages(); error('');
    } catch (cause) { $('message-feedback').textContent = cause.message; }
    finally { button.disabled = false; button.textContent = 'Send notification'; }
  });
  window.AudiencePanel = {
    enter() { if (!loaded) { loaded = true; loadUsers(); loadMessages(); loadVersion(); } },
    refresh() { loadUsers(); loadMessages(); loadVersion(); },
  };
})();
