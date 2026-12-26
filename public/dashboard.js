const $ = id => document.getElementById(id);
let token = sessionStorage.getItem('mh_token') || '';
let reports = [];
let filter = 'all';
let graph;
let moviesLoaded = false;
let requestVersion = 0;
const names = { title_mismatch: 'Title differs', not_playing: 'Not playing', lagging: 'Lagging', wrong_thumbnail: 'Wrong poster', other: 'Other' };

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers },
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error(`Server returned HTTP ${response.status}. Check the Netlify function logs.`); }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function showError(error) { $('message').hidden = false; $('message').textContent = error.message; }
function clearError() { $('message').hidden = true; $('message').textContent = ''; }
function text(value) { return document.createTextNode(String(value ?? '')); }

function renderRanks(id, items) {
  const root = $(id); root.replaceChildren();
  if (!items.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'No data in this period yet.'; root.append(empty); return; }
  const max = Math.max(...items.map(item => item.count), 1);
  items.forEach((item, index) => {
    const row = document.createElement('div'); row.className = 'rank-row';
    const number = document.createElement('span'); number.className = 'rank-number'; number.textContent = String(index + 1).padStart(2, '0');
    const info = document.createElement('div'); info.className = 'rank-info';
    const title = document.createElement('span'); title.title = item.title || ''; title.append(text(item.title));
    const track = document.createElement('div'); track.className = 'rank-track';
    const fill = document.createElement('i'); fill.style.width = `${item.count / max * 100}%`; track.append(fill); info.append(title, track);
    const count = document.createElement('strong'); count.append(text(item.count)); row.append(number, info, count); root.append(row);
  });
}

function renderChart(series) {
  $('growth-data').textContent = series.map(point => `${point.day}: ${point.cumulative} total, ${point.new} new, ${point.active} active`).join('; ');
  if (!window.Chart) { $('growth-fallback').hidden = false; return; }
  $('growth-fallback').hidden = true;
  graph?.destroy();
  graph = new Chart($('growth-chart'), {
    type: 'line',
    data: {
      labels: series.map(point => new Date(`${point.day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })),
      datasets: [
        { label: 'Total tracked installs', data: series.map(point => point.cumulative), borderColor: '#76de98', backgroundColor: 'rgba(84,204,125,.14)', fill: true, pointRadius: series.length > 10 ? 2 : 5, pointHoverRadius: 6, tension: .32, borderWidth: 2 },
        { label: 'Daily active', data: series.map(point => point.active), borderColor: '#9ab5a3', fill: false, pointRadius: 0, tension: .32, borderWidth: 1.5 },
      ],
    },
    options: { maintainAspectRatio: false, responsive: true, interaction: { intersect: false, mode: 'index' },
      plugins: { legend: { labels: { color: '#9bb3a2', boxWidth: 10, usePointStyle: true } }, tooltip: { backgroundColor: '#15291a' } },
      scales: { x: { ticks: { color: '#88a590', maxTicksLimit: 7 }, grid: { display: false } }, y: { beginAtZero: true, ticks: { color: '#88a590', precision: 0 }, grid: { color: '#264131' } } } },
  });
}

async function loadDashboard() {
  const version = ++requestVersion;
  const days = $('period').value;
  const likesDays = $('likes-period').value;
  const genreDays = $('genre-period').value;
  const dataRequest = request(`/api/analytics?days=${days}&likesDays=${likesDays}`);
  const genreRequest = genreDays === days ? dataRequest : request(`/api/analytics?days=${genreDays}&likesDays=${likesDays}`);
  const [data, genreData] = await Promise.all([dataRequest, genreRequest]);
  if (version !== requestVersion) return;
  $('active-installs').textContent = data.activeInstalls.toLocaleString();
  $('app-hours').textContent = `${data.totalHours.toLocaleString()} h`;
  $('new-installs').textContent = data.newInstalls.toLocaleString();
  $('movie-starts').textContent = data.watchStarts.toLocaleString();
  $('analytics-note').textContent = data.note;
  renderRanks('genres', genreData.topGenres);
  renderRanks('dashboard-likes', data.mostLiked);
  renderChart(data.series);
}

function movieLink(id, title) {
  const link = document.createElement('a'); link.href = `/movies.html#movie-${encodeURIComponent(id)}`; link.append(text(title || id));
  link.addEventListener('click', event => {
    event.preventDefault(); sessionStorage.setItem('mh_open_movie', id);
    const wasLoaded = moviesLoaded;
    navigate('movies');
    const frame = $('movie-editor');
    if (wasLoaded && frame.contentWindow) frame.contentWindow.location.reload();
  });
  return link;
}

function renderReports() {
  const query = $('report-search').value.toLowerCase().trim();
  const subset = reports.filter(item => (filter === 'all' || item.status === filter) &&
    (!query || `${item.id} ${item.movieTitle} ${item.reason} ${item.detail}`.toLowerCase().includes(query)));
  const tbody = $('report-rows'); tbody.replaceChildren(); $('report-empty').hidden = subset.length > 0;
  for (const report of subset) {
    const row = tbody.insertRow();
    const id = row.insertCell(); id.className = 'issue-id'; id.append(text(report.id));
    const date = document.createElement('small'); date.append(text(new Date(report.createdAt).toLocaleString())); id.append(date);
    row.insertCell().append(movieLink(report.movieId, report.movieTitle));
    row.insertCell().append(text(report.reason)); row.insertCell().append(text(report.detail || '—'));
    const status = row.insertCell(); const badge = document.createElement('span'); badge.className = `badge ${report.status}`; badge.append(text(report.status)); status.append(badge);
    const button = document.createElement('button'); button.className = 'row-action'; button.append(text(report.status === 'open' ? 'Resolve' : 'Reopen'));
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await request(`/api/reports/${encodeURIComponent(report.id)}`, { method: 'PATCH', body: JSON.stringify({ status: report.status === 'open' ? 'resolved' : 'open' }) }); await loadReports(); clearError(); }
      catch (error) { showError(error); button.disabled = false; }
    });
    status.append(button);
  }
}

async function loadReports() {
  const data = await request('/api/reports');
  reports = data.reports;
  $('report-total').textContent = data.stats.total.toLocaleString();
  $('report-open').textContent = data.stats.open.toLocaleString();
  $('reported-movies').textContent = new Set(reports.map(item => item.movieId)).size.toLocaleString();
  $('nav-open').textContent = data.stats.open;
  $('nav-open').hidden = !data.stats.open;
  renderRanks('reasons', Object.entries(data.stats.byType).map(([type, count]) => ({ title: names[type] || type, count })).filter(item => item.count));
  renderRanks('reported-top', data.stats.mostReported);
  renderRanks('reports-liked', data.stats.mostLiked);
  renderReports();
}

async function refresh() {
  clearError();
  const view = location.hash.slice(1) || 'dashboard';
  try {
    if (view === 'dashboard') await loadDashboard();
    if (view === 'reports') await loadReports();
  } catch (error) { showError(error); }
}

function navigate(view) {
  if (!['dashboard', 'movies', 'reports'].includes(view)) view = 'dashboard';
  location.hash = view;
  $('view-name').textContent = view[0].toUpperCase() + view.slice(1);
  document.querySelectorAll('.view').forEach(item => item.classList.toggle('active', item.id === `${view}-view`));
  document.querySelectorAll('.nav-link').forEach(item => item.classList.toggle('active', item.dataset.view === view));
  document.querySelector('.sidebar').classList.remove('open');
  if (view === 'movies' && !moviesLoaded) { moviesLoaded = true; $('movie-editor').src = '/movies.html'; }
  if (token) refresh();
}

async function signIn(password) {
  token = password;
  try {
    await request('/api/reports');
    sessionStorage.setItem('mh_token', token);
    $('login').hidden = true;
    navigate(location.hash.slice(1) || 'dashboard');
  } catch (error) { token = ''; $('login-error').textContent = error.message === 'Unauthorized' ? 'Incorrect password.' : error.message; }
}

$('login-form').addEventListener('submit', event => { event.preventDefault(); signIn($('password').value); });
$('logout').addEventListener('click', () => { sessionStorage.removeItem('mh_token'); token = ''; location.reload(); });
$('refresh').addEventListener('click', () => {
  if (location.hash === '#movies' && moviesLoaded) $('movie-editor').contentWindow?.location.reload();
  else refresh();
});
$('period').addEventListener('change', refresh);
$('likes-period').addEventListener('change', refresh);
$('genre-period').addEventListener('change', refresh);
$('report-search').addEventListener('input', renderReports);
document.querySelectorAll('[data-report-filter]').forEach(button => button.addEventListener('click', () => {
  filter = button.dataset.reportFilter;
  document.querySelectorAll('[data-report-filter]').forEach(item => item.classList.toggle('selected', item === button));
  renderReports();
}));
document.querySelectorAll('.nav-link').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
$('mobile-menu').addEventListener('click', () => document.querySelector('.sidebar').classList.toggle('open'));
$('add-movie').addEventListener('click', () => {
  if (!moviesLoaded) { moviesLoaded = true; $('movie-editor').src = '/movies.html'; }
  const frame = $('movie-editor');
  const open = () => frame.contentWindow?.openAddModal?.();
  if (frame.contentDocument?.readyState === 'complete' && frame.contentWindow?.openAddModal) open();
  else frame.addEventListener('load', open, { once: true });
});
window.addEventListener('hashchange', () => navigate(location.hash.slice(1)));
if (token) signIn(token);
else navigate(location.hash.slice(1) || 'dashboard');
