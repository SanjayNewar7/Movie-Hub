import { randomUUID } from 'node:crypto';
import { getStore } from '@netlify/blobs';

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
const json = (status, value) => new Response(JSON.stringify(value), { status, headers });
const idPattern = /^[A-Za-z0-9_-]{16,80}$/;
const audiences = ['all', 'new7', 'new28', 'less_active', 'highly_active'];
const store = () => getStore({ name: 'slideshow-config', consistency: 'strong' });
const empty = () => ({ templates: [], active: {} });
const admin = req => Boolean(process.env.ADMIN_PASSWORD && req.headers.get('authorization') === `Bearer ${process.env.ADMIN_PASSWORD}`);

async function readBody(req) {
  if (Number(req.headers.get('content-length')) > 4096) throw new Error('Too large');
  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > 4096) throw new Error('Too large');
  return JSON.parse(raw);
}
function activeSeconds(summary, now) {
  const cutoff = new Date(now - 27 * 86400000).toISOString().slice(0, 10);
  return Object.entries(summary?.days || {}).reduce((total, [day, seconds]) =>
    day >= cutoff ? total + Math.max(0, Number(seconds) || 0) : total, 0);
}
function segments(user, summary, now) {
  const age = (now - Date.parse(user.firstSeenAt || 0)) / 86400000;
  const matching = [];
  if (age < 7) matching.push('new7');
  if (age < 28) matching.push('new28');
  const seconds = activeSeconds(summary, now);
  if (seconds >= 4 * 3600) matching.push('highly_active');
  else if (seconds < 30 * 60) matching.push('less_active');
  matching.push('all');
  return matching;
}

export default async req => {
  if (req.method === 'OPTIONS') return new Response('', { status: 204, headers });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/slideshows\/?|^\/\.netlify\/functions\/slideshows\/?/, '');
  try {
    if (req.method === 'GET' && path === 'current') {
      const installationId = url.searchParams.get('installationId') || '';
      if (!idPattern.test(installationId)) return json(400, { error: 'Invalid installation' });
      const config = await store().get('config', { type: 'json' }) || empty();
      if (!Object.keys(config.active || {}).length) return json(200, { mode: 'default' });
      const user = await getStore({ name: 'app-installations', consistency: 'strong' }).get(installationId, { type: 'json' });
      const summary = await getStore({ name: 'audience-activity', consistency: 'strong' }).get(installationId, { type: 'json' });
      const matching = user ? segments(user, summary, Date.now()) : ['all'];
      const audience = matching.find(candidate => config.templates.some(item =>
        item.id === config.active[candidate] && item.movies?.length)) || 'all';
      const templateId = config.active[audience];
      const template = config.templates.find(item => item.id === templateId && item.movies?.length);
      return json(200, template ? { mode: 'custom', templateId: template.id, audience, title: template.title, movies: template.movies } : { mode: 'default' });
    }

    if (!admin(req)) return json(401, { error: 'Unauthorized' });
    const blob = store();
    const config = await blob.get('config', { type: 'json' }) || empty();
    if (req.method === 'GET' && !path) return json(200, config);
    if (req.method === 'POST' && path === 'template') {
      const data = await readBody(req);
      const title = typeof data.title === 'string' ? data.title.trim() : '';
      const movieIds = data.movieIds;
      if (!title || title.length > 60 || !Array.isArray(movieIds) || movieIds.length < 1 || movieIds.length > 8 ||
          new Set(movieIds).size !== movieIds.length || movieIds.some(id => typeof id !== 'string' || !/^movie_[A-Za-z0-9_-]{1,80}$/.test(id))) {
        return json(400, { error: 'Choose a name and 1 to 8 distinct movies' });
      }
      const index = await getStore({ name: 'movies', consistency: 'strong' }).get('movies_index', { type: 'json' }) || [];
      const byId = new Map(index.map(movie => [movie.id, movie]));
      if (movieIds.some(id => !byId.has(id))) return json(400, { error: 'One or more movies are no longer in the catalog' });
      const id = typeof data.id === 'string' && config.templates.some(item => item.id === data.id) ? data.id : `slideshow_${randomUUID()}`;
      const previous = config.templates.find(item => item.id === id);
      const template = { id, title, movieIds, movies: movieIds.map(movieId => byId.get(movieId)),
        createdAt: previous?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
      config.templates = [...config.templates.filter(item => item.id !== id), template];
      await blob.setJSON('config', config);
      return json(200, { success: true, template });
    }
    if (req.method === 'POST' && path === 'activate') {
      const { audience, templateId } = await readBody(req);
      if (!audiences.includes(audience) || templateId !== null && !config.templates.some(item => item.id === templateId)) {
        return json(400, { error: 'Invalid audience or template' });
      }
      if (templateId === null) delete config.active[audience];
      else config.active[audience] = templateId;
      await blob.setJSON('config', config);
      return json(200, { success: true, active: config.active });
    }
    if (req.method === 'DELETE' && path.startsWith('template/')) {
      const id = path.slice('template/'.length);
      if (!config.templates.some(item => item.id === id)) return json(404, { error: 'Template not found' });
      config.templates = config.templates.filter(item => item.id !== id);
      for (const audience of Object.keys(config.active)) if (config.active[audience] === id) delete config.active[audience];
      await blob.setJSON('config', config);
      return json(200, { success: true });
    }
    return json(405, { error: 'Method not allowed' });
  } catch (error) {
    console.error('Slideshow API error', error);
    return json(error instanceof SyntaxError || error.message === 'Too large' ? 400 : 500, { error: 'Could not process slideshow request' });
  }
};

export const config = { path: ['/api/slideshows', '/api/slideshows/*'] };
