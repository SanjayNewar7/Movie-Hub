(() => {
  const $ = id => document.getElementById(id);
  const labels = { all: 'All users', new7: 'New: first 7 days', new28: 'New: first 28 days',
    less_active: 'Less active', highly_active: 'Highly active' };
  let templates = [], active = {}, selected = [], editingId = null;
  let searchTimer, searchRequest, searchVersion = 0;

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
    node.src = movie.thumbnail || ''; node.onerror = () => { node.hidden = true; }; return node;
  };
  function feedback(message) { $('slide-feedback').textContent = message; }
  function renderSelected() {
    $('slide-count').textContent = `${selected.length} / 8`;
    const root = $('slide-selected'); root.replaceChildren();
    if (!selected.length) { const hint = document.createElement('p'); hint.className = 'muted'; hint.textContent = 'Search above and add up to eight movies in display order.'; root.append(hint); return; }
    selected.forEach((movie, index) => {
      const row = document.createElement('div'); row.className = 'slide-movie';
      const number = document.createElement('b'); number.textContent = String(index + 1).padStart(2, '0');
      const title = document.createElement('span'); title.textContent = movie.title;
      const controls = document.createElement('div');
      controls.append(button('↑', () => { if (index) { [selected[index - 1], selected[index]] = [selected[index], selected[index - 1]]; renderSelected(); } }),
        button('↓', () => { if (index < selected.length - 1) { [selected[index + 1], selected[index]] = [selected[index], selected[index + 1]]; renderSelected(); } }),
        button('Remove', () => { selected.splice(index, 1); renderSelected(); }));
      row.append(number, image(movie), title, controls); root.append(row);
    });
  }
  function reset() {
    editingId = null; selected = []; $('slide-title').value = ''; $('slide-search').value = '';
    $('slide-results').replaceChildren(); $('slide-editor-heading').textContent = 'New slideshow';
    feedback(''); renderSelected();
  }
  function renderResults(movies) {
    const root = $('slide-results'); root.replaceChildren();
    if (!movies.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'No matching movies.'; root.append(empty); return; }
    movies.forEach(movie => {
      const row = document.createElement('div'); row.className = 'slide-movie';
      const title = document.createElement('span'); title.textContent = `${movie.title} · ${movie.year || ''}`;
      row.append(image(movie), title, button('Add', () => {
        if (selected.some(item => item.id === movie.id)) return feedback('That movie is already selected.');
        if (selected.length >= 8) return feedback('A slideshow can have up to eight movies.');
        selected.push(movie); feedback(''); renderSelected();
      })); root.append(row);
    });
  }
  async function search() {
    const query = $('slide-search').value.trim();
    const version = ++searchVersion;
    searchRequest?.abort(); searchRequest = new AbortController();
    if (query.length < 2) { $('slide-results').replaceChildren(); return; }
    try {
      const response = await fetch(`/api/movies?page=1&limit=8&q=${encodeURIComponent(query)}`, { signal: searchRequest.signal });
      const data = await response.json();
      if (version === searchVersion) renderResults(data.movies || []);
    } catch (error) { if (error.name !== 'AbortError' && version === searchVersion) feedback('Movie search is unavailable.'); }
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
        $('slide-editor-heading').textContent = 'Edit slideshow'; feedback(''); renderSelected();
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
  $('slide-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 250); });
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
  window.SlideshowPanel = { enter: () => load().catch(error => feedback(error.message)), refresh: () => load().catch(error => feedback(error.message)) };
  renderSelected();
})();
