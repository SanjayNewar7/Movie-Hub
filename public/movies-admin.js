(() => {
  const $ = id => document.getElementById(id);
  const pageSize = 16;
  let page = 1;
  let query = '';
  let loaded = false;
  let busy = false;
  let selectedId = null;
  let deleteId = null;
  let requestId = 0;
  let pending = null;
  let searchTimer;
  let previewTimer;
  const genres = ['Action', 'Adventure', 'Animation', 'Anime', 'Comedy', 'Crime', 'Documentary',
    'Drama', 'Fantasy', 'Horror', 'Musical', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller', 'Western'];
  const genreInput = $('movie-form').elements.genre;
  const genreSelect = document.createElement('select');
  genreSelect.name = 'genre'; genreSelect.id = 'movie-genre';
  genreSelect.append(new Option('Select genre', ''));
  for (const genre of genres) genreSelect.append(new Option(genre, genre));
  genreInput.replaceWith(genreSelect);
  const thumbnailInput = $('movie-form').elements.thumbnail;
  const preview = document.createElement('div'); preview.className = 'thumbnail-preview'; preview.hidden = true;
  const previewImage = document.createElement('img'); previewImage.alt = 'Thumbnail preview';
  const previewStatus = document.createElement('small'); previewStatus.textContent = 'Preview';
  preview.append(previewImage, previewStatus); thumbnailInput.parentElement.append(preview);

  async function api(path, options = {}) {
    const response = await fetch(`/api/movies${path}`, {
      cache: 'no-store', ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('mh_token') || ''}`, ...options.headers },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Movie request failed (${response.status})`);
    return data;
  }

  function message(value) {
    const banner = $('message');
    banner.textContent = value;
    banner.hidden = !value;
  }

  function button(label, className, action) {
    const item = document.createElement('button');
    item.type = 'button'; item.className = className; item.textContent = label;
    item.addEventListener('click', action);
    return item;
  }

  function posterUrl(value) {
    try {
      const url = new URL(value);
      if (url.hostname === 'res.cloudinary.com' && url.pathname.includes('/image/upload/') &&
          !/\/image\/upload\/(?:[^/]*\/)*(?:w_|c_|f_|q_)/.test(url.pathname)) {
        url.pathname = url.pathname.replace('/image/upload/', '/image/upload/w_480,c_limit/f_auto/q_auto/');
      }
      return url.href;
    } catch { return value; }
  }

  function updatePreview() {
    clearTimeout(previewTimer);
    const value = thumbnailInput.value.trim();
    previewImage.removeAttribute('src'); preview.hidden = !value;
    if (!value) return;
    let url;
    try { url = new URL(value); if (!['https:', 'http:'].includes(url.protocol)) throw new Error(); }
    catch { previewStatus.textContent = 'Enter a valid image URL'; return; }
    previewStatus.textContent = 'Loading preview…';
    previewTimer = setTimeout(() => { previewImage.src = posterUrl(url.href); }, 300);
  }
  previewImage.addEventListener('load', () => { previewStatus.textContent = 'Thumbnail preview'; });
  previewImage.addEventListener('error', () => { previewStatus.textContent = 'Preview unavailable. Check the image link.'; });
  thumbnailInput.addEventListener('input', updatePreview);

  function makeRow(movie) {
    const row = document.createElement('article'); row.className = 'catalog-row';
    const poster = document.createElement('div'); poster.className = 'catalog-poster';
    if (movie.thumbnail && /^https?:\/\//i.test(movie.thumbnail)) {
      const image = document.createElement('img');
      image.src = posterUrl(movie.thumbnail); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
      image.addEventListener('error', () => image.remove()); poster.append(image);
    }
    const details = document.createElement('div'); details.className = 'catalog-details';
    const title = document.createElement('strong'); title.textContent = movie.title || 'Untitled movie';
    const meta = document.createElement('span'); meta.textContent = [movie.genre, movie.year, movie.distributor].filter(Boolean).join('  ·  ');
    details.append(title, meta);
    const actions = document.createElement('div'); actions.className = 'catalog-actions';
    actions.append(button('Edit', 'page-button', () => edit(movie)), button('Delete', 'delete-link', () => confirmDelete(movie)));
    row.append(poster, details, actions); return row;
  }

  async function load(reset = false) {
    if (reset) page = 1;
    const id = ++requestId;
    pending?.abort(); pending = new AbortController();
    $('movie-list').setAttribute('aria-busy', 'true');
    $('movie-count').textContent = 'Loading movies…';
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
      if (query) params.set('q', query);
      const data = await api(`?${params}`, { signal: pending.signal });
      if (id !== requestId) return;
      const fragment = document.createDocumentFragment();
      for (const movie of data.movies || []) fragment.append(makeRow(movie));
      $('movie-list').replaceChildren(fragment);
      const total = data.pagination?.total ?? data.movies?.length ?? 0;
      const pages = Math.max(1, data.pagination?.totalPages || 1);
      if (page > pages) { page = pages; return load(); }
      $('movie-count').textContent = `${total.toLocaleString()} ${total === 1 ? 'movie' : 'movies'}`;
      $('movie-page-label').textContent = `Page ${page} of ${pages}`;
      $('movie-prev').disabled = page <= 1;
      $('movie-next').disabled = !data.pagination?.hasNext;
      $('movie-empty').hidden = Boolean(data.movies?.length);
      loaded = true; message('');
    } catch (error) {
      if (error.name !== 'AbortError' && id === requestId) {
        $('movie-count').textContent = 'Could not load catalog'; message(error.message);
      }
    } finally {
      if (id === requestId) $('movie-list').removeAttribute('aria-busy');
    }
  }

  function closeModal() {
    $('movie-modal').hidden = true; selectedId = null; document.body.classList.remove('dialog-open');
  }

  function add() {
    selectedId = null; $('movie-form').reset(); $('movie-modal-title').textContent = 'Add movie';
    updatePreview();
    $('movie-save').textContent = 'Add movie'; $('movie-modal').hidden = false;
    document.body.classList.add('dialog-open'); $('movie-form').elements.title.focus();
  }

  function edit(movie) {
    selectedId = movie.id; $('movie-form').reset();
    if (movie.genre && ![...genreSelect.options].some(option => option.value === movie.genre)) {
      genreSelect.append(new Option(movie.genre, movie.genre));
    }
    for (const name of ['title', 'genre', 'year', 'distributor', 'youtubeLink', 'thumbnail', 'description']) {
      $('movie-form').elements[name].value = movie[name] ?? '';
    }
    $('movie-form').elements.cast.value = Array.isArray(movie.cast) ? movie.cast.join(', ') : movie.cast || '';
    updatePreview();
    $('movie-modal-title').textContent = 'Edit movie'; $('movie-save').textContent = 'Save changes';
    $('movie-modal').hidden = false; document.body.classList.add('dialog-open');
    $('movie-form').elements.title.focus();
  }

  function confirmDelete(movie) {
    deleteId = movie.id; $('delete-description').textContent = `“${movie.title}” will be permanently removed from the catalog.`;
    $('delete-modal').hidden = false; document.body.classList.add('dialog-open');
    $('delete-cancel').focus();
  }

  function closeDelete() {
    deleteId = null; $('delete-modal').hidden = true; document.body.classList.remove('dialog-open');
  }

  async function openPendingMovie() {
    const movieId = sessionStorage.getItem('mh_open_movie');
    if (!movieId || !/^movie_[A-Za-z0-9_-]{1,80}$/.test(movieId)) return;
    sessionStorage.removeItem('mh_open_movie');
    try { const data = await api(`/${encodeURIComponent(movieId)}`); edit(data.movie); }
    catch (error) { message(error.message); }
  }

  $('movie-search').addEventListener('input', event => {
    clearTimeout(searchTimer);
    query = event.target.value.trim();
    searchTimer = setTimeout(() => load(true), 250);
  });
  $('movie-prev').addEventListener('click', () => { if (page > 1) { page--; load(); } });
  $('movie-next').addEventListener('click', () => { page++; load(); });
  $('movie-close').addEventListener('click', closeModal);
  $('movie-cancel').addEventListener('click', closeModal);
  $('delete-cancel').addEventListener('click', closeDelete);
  $('movie-modal').addEventListener('click', event => { if (event.target === $('movie-modal')) closeModal(); });
  $('delete-modal').addEventListener('click', event => { if (event.target === $('delete-modal')) closeDelete(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { if (!$('delete-modal').hidden) closeDelete(); else if (!$('movie-modal').hidden) closeModal(); } });
  $('movie-form').addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return; busy = true;
    const save = $('movie-save'); save.disabled = true; save.textContent = 'Saving…';
    const editing = Boolean(selectedId);
    const fields = $('movie-form').elements;
    const payload = {
      title: fields.title.value.trim(), genre: fields.genre.value.trim(), year: Number(fields.year.value),
      distributor: fields.distributor.value.trim(), cast: fields.cast.value.split(',').map(value => value.trim()).filter(Boolean),
      youtubeLink: fields.youtubeLink.value.trim(), thumbnail: fields.thumbnail.value.trim(), description: fields.description.value.trim(),
    };
    try {
      await api(selectedId ? `/${encodeURIComponent(selectedId)}` : '', { method: selectedId ? 'PUT' : 'POST', body: JSON.stringify(payload) });
      closeModal(); await load(!editing); message('');
    } catch (error) { message(error.message); }
    finally { busy = false; save.disabled = false; save.textContent = editing ? 'Save changes' : 'Add movie'; }
  });
  $('delete-confirm').addEventListener('click', async () => {
    if (!deleteId || busy) return; busy = true;
    const id = deleteId; $('delete-confirm').disabled = true; $('delete-confirm').textContent = 'Deleting…';
    try { await api(`/${encodeURIComponent(id)}`, { method: 'DELETE' }); closeDelete(); await load(); message(''); }
    catch (error) { message(error.message); }
    finally { busy = false; $('delete-confirm').disabled = false; $('delete-confirm').textContent = 'Delete movie'; }
  });

  window.MovieCatalog = {
    enter() { if (!loaded) load(); openPendingMovie(); },
    refresh() { load(); }, add,
  };
})();
