(() => {
  const $ = id => document.getElementById(id);
  const labels = { all: 'All users', new7: 'New: first 7 days', new28: 'New: first 28 days',
    less_active: 'Less active', highly_active: 'Highly active' };
  let templates = [], active = {}, selected = [], editingId = null;
  let searchTimer, searchRequest, searchVersion = 0, catalogPage = 1, catalogMovies = [];

  async function api(path, options = {}) {
    const response = await fetch(`/api/slideshows${path}`, {
      cache: 'no-store', ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('mh_token') || ''}`, ...options.headers },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }
  const button = (label, click, className = 'page-button') => {
    const node = document.createElement('button'); node.type = 'button'; node.className = className;
    node.textContent = label; node.addEventListener('click', click); return node;
  };
  const image = movie => {
    const node = document.createElement('img'); node.alt = ''; node.loading = 'lazy';
    node.decoding = 'async';
    const source = movie.thumbnail || '';
    node.src = source.includes('res.cloudinary.com/') && source.includes('/image/upload/')
      ? source.replace('/image/upload/', '/image/upload/w_320,h_440,c_fill,f_auto,q_auto/') : source;
    node.onerror = () => { node.hidden = true; }; return node;
  };
  function feedback(message) { $('slide-feedback').textContent = message; }
  function renderSelected() {
    $('slide-count').textContent = `${selected.length} / 8`;
    const root = $('slide-selected'); root.replaceChildren();
    if (!selected.length) { const hint = document.createElement('p'); hint.className = 'muted'; hint.textContent = 'Choose up to eight movies from the catalog below.'; root.append(hint); return; }
    selected.forEach((movie, index) => {
      const row = document.createElement('div'); row.className = 'slide-movie';
      const number = document.createElement('b'); number.textContent = String(index + 1).padStart(2, '0');
      const title = document.createElement('span'); title.textContent = movie.title;
      const controls = document.createElement('div');
      controls.append(button('↑', () => { if (index) { [selected[index - 1], selected[index]] = [selected[index], selected[index - 1]]; renderSelected(); } }),
        button('↓', () => { if (index < selected.length - 1) { [selected[index + 1], selected[index]] = [selected[index], selected[index + 1]]; renderSelected(); } }),
        button('Remove', () => { selected.splice(index, 1); renderSelected(); renderCatalog(); }));
      row.append(number, image(movie), title, controls); root.append(row);
    });
  }
  function reset() {
    editingId = null; selected = []; $('slide-title').value = '';
    $('slide-editor-heading').textContent = 'New slideshow';
    feedback(''); renderSelected(); renderCatalog();
  }
  function renderCatalog() {
    const root = $('slide-catalog'); root.replaceChildren();
    $('slide-catalog-empty').hidden = catalogMovies.length > 0;
    for (const movie of catalogMovies) {
      const chosen = selected.some(item => item.id === movie.id);
      const card = button('', () => {
        if (chosen) selected = selected.filter(item => item.id !== movie.id);
        else if (selected.length >= 8) return feedback('A slideshow can have up to eight movies.');
        else selected.push(movie);
        feedback(''); renderSelected(); renderCatalog();
      }, `slide-catalog-card${chosen ? ' selected' : ''}`);
      card.setAttribute('aria-pressed', String(chosen));
      card.setAttribute('aria-label', `${chosen ? 'Remove' : 'Select'} ${movie.title}`);
      const title = document.createElement('strong'); title.textContent = movie.title;
      const meta = document.createElement('small'); meta.textContent = `${movie.year || ''}${movie.genre ? ` · ${movie.genre}` : ''}`;
      const mark = document.createElement('span'); mark.className = 'slide-catalog-mark'; mark.textContent = chosen ? 'Selected' : 'Select';
      card.append(image(movie), title, meta, mark); root.append(card);
    }
  }
  async function loadCatalog() {
    const query = $('slide-search').value.trim();
    const version = ++searchVersion;
    searchRequest?.abort(); searchRequest = new AbortController();
    $('slide-catalog-count').textContent = 'Loading…';
    try {
      const params = new URLSearchParams({ page: String(catalogPage), limit: '36' });
      if (query) params.set('q', query);
      const response = await fetch(`/api/movies?${params}`, { signal: searchRequest.signal });
      if (!response.ok) throw new Error('Movie catalog is unavailable.');
      const data = await response.json();
      if (version !== searchVersion) return;
      catalogMovies = data.movies || []; renderCatalog();
      $('slide-catalog-count').textContent = `${data.pagination?.total || 0} movies`;
      const pages = Math.max(1, data.pagination?.totalPages || 1);
      $('slide-page-label').textContent = `Page ${catalogPage} of ${pages} · 36 per page`;
      $('slide-prev').disabled = catalogPage <= 1;
      $('slide-next').disabled = catalogPage >= pages;
    } catch (error) { if (error.name !== 'AbortError' && version === searchVersion) { $('slide-catalog-count').textContent = 'Unavailable'; feedback(error.message); } }
  }
  function renderTemplates() {
    const root = $('slide-templates'); root.replaceChildren();
    const activeRow = document.createElement('div'); activeRow.className = 'slide-active';
    for (const [audience, label] of Object.entries(labels)) {
      const row = document.createElement('div');
      const name = document.createElement('span'); name.textContent = label;
      const current = templates.find(item => item.id === active[audience]);
      const assigned = document.createElement('strong'); assigned.textContent = current?.title || 'Automatic';
      row.append(name, assigned);
      if (current) row.append(button('Use automatic', async () => {
        try { await api('/activate', { method: 'POST', body: JSON.stringify({ audience, templateId: null }) }); await load(); }
        catch (error) { feedback(error.message); }
      }));
      activeRow.append(row);
    }
    root.append(activeRow);
    if (!templates.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'No saved templates yet. Build one on the left.'; root.append(empty); }
    templates.forEach(template => {
      const card = document.createElement('div'); card.className = 'slide-template';
      const heading = document.createElement('div'); heading.className = 'slide-template-heading';
      const title = document.createElement('strong'); title.textContent = template.title;
      const meta = document.createElement('small'); meta.textContent = `${template.movies.length} movies`;
      heading.append(title, meta);
      const posters = document.createElement('div'); posters.className = 'slide-posters';
      template.movies.slice(0, 5).forEach(movie => posters.append(image(movie)));
      const assignment = document.createElement('div'); assignment.className = 'slide-assign';
      const select = document.createElement('select'); select.setAttribute('aria-label', `Audience for ${template.title}`);
      for (const [value, label] of Object.entries(labels)) select.append(new Option(label, value));
      const activated = button('Activate', async () => {
        activated.disabled = true;
        try { await api('/activate', { method: 'POST', body: JSON.stringify({ audience: select.value, templateId: template.id }) }); await load(); feedback(`${template.title} is active for ${labels[select.value]}.`); }
        catch (error) { feedback(error.message); activated.disabled = false; }
      }, 'primary'); assignment.append(select, activated);
      const controls = document.createElement('div'); controls.className = 'slide-template-controls';
      controls.append(button('Edit', () => {
        editingId = template.id; selected = [...template.movies]; $('slide-title').value = template.title;
        $('slide-editor-heading').textContent = 'Edit slideshow'; feedback(''); renderSelected(); renderCatalog();
        $('slide-title').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }), button('Delete', async () => {
        if (!confirm(`Delete “${template.title}”? Active audiences will use automatic recommendations.`)) return;
        try { await api(`/template/${encodeURIComponent(template.id)}`, { method: 'DELETE' }); if (editingId === template.id) reset(); await load(); }
        catch (error) { feedback(error.message); }
      }));
      card.append(heading, posters, assignment, controls); root.append(card);
    });
  }
  async function load() {
    const data = await api(''); templates = data.templates || []; active = data.active || {}; renderTemplates();
  }
  $('slide-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { catalogPage = 1; loadCatalog(); }, 250); });
  $('slide-clear-search').addEventListener('click', () => { $('slide-search').value = ''; catalogPage = 1; loadCatalog(); });
  $('slide-prev').addEventListener('click', () => { if (catalogPage > 1) { catalogPage--; loadCatalog(); } });
  $('slide-next').addEventListener('click', () => { catalogPage++; loadCatalog(); });
  $('slide-reset').addEventListener('click', reset);
  $('slide-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected.length) return feedback('Add at least one movie.');
    const submit = event.submitter; if (submit) submit.disabled = true;
    try {
      await api('/template', { method: 'POST', body: JSON.stringify({ id: editingId, title: $('slide-title').value.trim(), movieIds: selected.map(movie => movie.id) }) });
      reset(); await load(); feedback('Template saved. Activate it for an audience when ready.');
    } catch (error) { feedback(error.message); }
    finally { if (submit) submit.disabled = false; }
  });
  window.SlideshowPanel = { enter: () => { load().catch(error => feedback(error.message)); loadCatalog(); }, refresh: () => { load().catch(error => feedback(error.message)); loadCatalog(); } };
  renderSelected();
})();
