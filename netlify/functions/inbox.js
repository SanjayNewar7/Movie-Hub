import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
const json = (status, value) => new Response(JSON.stringify(value), { status, headers });
const idPattern = /^[A-Za-z0-9_-]{16,80}$/;
const messagePattern = /^message_[a-f0-9-]{36}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const installs = () => getStore({ name: 'app-installations', consistency: 'strong' });
const campaigns = () => getStore({ name: 'admin-messages', consistency: 'strong' });
const deliveries = () => getStore({ name: 'admin-message-deliveries', consistency: 'strong' });
const usernames = () => getStore({ name: 'app-usernames', consistency: 'strong' });
const settings = () => getStore({ name: 'app-settings', consistency: 'strong' });
const admin = req => Boolean(process.env.ADMIN_PASSWORD && req.headers.get('authorization') === `Bearer ${process.env.ADMIN_PASSWORD}`);
const isRelease = user => user.distribution !== 'debug';
async function currentVersion(users) {
  const configured = await settings().get('current-release', { type: 'json' });
  return configured || { buildNumber: users.filter(isRelease).reduce((max, user) => Math.max(max, user.buildNumber || 0), 0), versionName: '', source: 'observed' };
}

async function body(req) {
  if (Number(req.headers.get('content-length')) > 4096) throw new Error('Too large');
  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > 4096) throw new Error('Too large');
  return JSON.parse(raw);
}
function validToken(user, token) {
  if (!user?.inboxTokenHash || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(user.inboxTokenHash, 'hex'), Buffer.from(hash(token), 'hex'));
}
async function all(store) {
  const { blobs } = await store.list();
  return (await Promise.all(blobs.map(({ key }) => store.get(key, { type: 'json' })))).filter(Boolean);
}
function publicUser(user) {
  return { installationId: user.installationId, username: user.username, versionName: user.versionName,
    buildNumber: user.buildNumber, distribution: user.distribution || 'release',
    firstSeenAt: user.firstSeenAt, lastSeenAt: user.lastSeenAt };
}
async function newUsername(installationId) {
  const store = usernames();
  for (let i = 0; i < 8; i++) {
    const username = `Viewer-${randomBytes(6).toString('hex').toUpperCase()}`;
    if (!await store.get(username)) { await store.setJSON(username, { installationId }); return username; }
  }
  throw new Error('Could not assign username');
}

export default async req => {
  if (req.method === 'OPTIONS') return new Response('', { status: 204, headers });
  const path = new URL(req.url).pathname.replace(/^\/api\/inbox\/?|^\/\.netlify\/functions\/inbox\/?/, '');
  try {
    if (req.method === 'POST' && path === 'register') {
      const data = await body(req);
      const { installationId, versionName, buildNumber, token, distribution } = data;
      if (!idPattern.test(installationId || '') || typeof versionName !== 'string' ||
          !/^[0-9A-Za-z.+_-]{1,32}$/.test(versionName) || !Number.isInteger(buildNumber) || buildNumber < 1 || buildNumber > 100000000 ||
          !['debug', 'release', undefined].includes(distribution)) {
        return json(400, { error: 'Invalid registration' });
      }
      const store = installs();
      const existing = await store.get(installationId, { type: 'json' }) || {};
      if (existing.inboxTokenHash && !validToken(existing, token)) return json(401, { error: 'Invalid device token' });
      const issuedToken = existing.inboxTokenHash ? null : randomBytes(32).toString('hex');
      const username = existing.username || await newUsername(installationId);
      const now = new Date().toISOString();
      const user = { ...existing, installationId, username, versionName, buildNumber,
        distribution: distribution || 'release',
        inboxTokenHash: existing.inboxTokenHash || hash(issuedToken),
        firstSeenAt: existing.firstSeenAt || now, lastSeenAt: now };
      await store.setJSON(installationId, user);
      return json(200, { success: true, user: publicUser(user), ...(issuedToken ? { token: issuedToken } : {}) });
    }

    if (req.method === 'POST' && (path === 'poll' || path === 'ack')) {
      const data = await body(req);
      if (!idPattern.test(data.installationId || '')) return json(400, { error: 'Invalid installation' });
      const user = await installs().get(data.installationId, { type: 'json' });
      if (!validToken(user, data.token)) return json(401, { error: 'Invalid device token' });
      const deliveryStore = deliveries();
      const record = await deliveryStore.get(data.installationId, { type: 'json' }) || { ids: [] };
      if (path === 'ack') {
        if (!Array.isArray(data.ids) || data.ids.length > 20 || data.ids.some(id => !messagePattern.test(id))) return json(400, { error: 'Invalid acknowledgements' });
        record.ids = [...new Set([...record.ids, ...data.ids])].slice(-500);
        await deliveryStore.setJSON(data.installationId, record);
        return json(200, { success: true });
      }
      const now = Date.now();
      const messages = (await all(campaigns()))
        .filter(item => now - Date.parse(item.createdAt) < 30 * 86400000 &&
          Date.parse(user.firstSeenAt) <= Date.parse(item.createdAt) &&
          !record.ids.includes(item.id) &&
          (item.audience === 'all' ||
            item.audience === 'device' && item.installationId === user.installationId ||
            item.audience === 'latest' && isRelease(user) && user.buildNumber >= item.latestBuild ||
            item.audience === 'older' && isRelease(user) && user.buildNumber < item.latestBuild))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, 10)
        .map(({ id, title, message, action }) => ({ id, title, message, action }));
      return json(200, { messages });
    }

    if (!admin(req)) return json(401, { error: 'Unauthorized' });
    if (path === 'version' && req.method === 'GET') {
      return json(200, { version: await currentVersion(await all(installs())) });
    }
    if (path === 'version' && req.method === 'POST') {
      const data = await body(req);
      if (!Number.isInteger(data.buildNumber) || data.buildNumber < 1 || data.buildNumber > 100000000 ||
          typeof data.versionName !== 'string' || !/^[0-9A-Za-z.+_-]{1,32}$/.test(data.versionName)) {
        return json(400, { error: 'Enter a valid release version and build number' });
      }
      const version = { buildNumber: data.buildNumber, versionName: data.versionName, source: 'admin' };
      await settings().setJSON('current-release', version);
      return json(200, { version });
    }
    if (req.method === 'GET' && path === 'users') {
      const params = new URL(req.url).searchParams;
      const filter = ['all', 'latest', 'older', 'debug'].includes(params.get('filter')) ? params.get('filter') : 'all';
      const query = (params.get('q') || '').trim().toLowerCase().slice(0, 80);
      const page = Math.max(1, Math.min(100000, Number.parseInt(params.get('page') || '1', 10) || 1));
      const users = (await all(installs())).filter(item => item.username && item.inboxTokenHash);
      const latestBuild = (await currentVersion(users)).buildNumber;
      const filtered = users.filter(item =>
        (filter === 'all' || filter === 'debug' && !isRelease(item) ||
          filter === 'latest' && isRelease(item) && item.buildNumber >= latestBuild ||
          filter === 'older' && isRelease(item) && item.buildNumber < latestBuild) &&
        (!query || `${item.username} ${item.versionName} ${item.installationId}`.toLowerCase().includes(query)))
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
      const limit = 25;
      return json(200, { users: filtered.slice((page - 1) * limit, page * limit).map(publicUser),
        total: filtered.length, latestBuild, page, totalPages: Math.max(1, Math.ceil(filtered.length / limit)) });
    }
    if (req.method === 'GET' && path === 'messages') {
      const messages = (await all(campaigns())).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
      return json(200, { messages });
    }
    if (req.method === 'POST' && path === 'send') {
      const data = await body(req);
      const { audience, installationId, title, message, action } = data;
      if (!['all', 'device', 'latest', 'older'].includes(audience) ||
          typeof title !== 'string' || !title.trim() || title.trim().length > 80 ||
          typeof message !== 'string' || !message.trim() || message.trim().length > 240 ||
          typeof action !== 'string' || !/^(home|movies|store|movie:movie_[A-Za-z0-9_-]{1,80})$/.test(action)) {
        return json(400, { error: 'Enter a title, message, audience and destination' });
      }
      if (action.startsWith('movie:') && !await getStore({ name: 'movies', consistency: 'strong' })
        .get(action.slice(6), { type: 'json' })) return json(404, { error: 'Movie not found' });
      const users = (await all(installs())).filter(item => item.username && item.inboxTokenHash);
      const latestBuild = (await currentVersion(users)).buildNumber;
      if (audience === 'device' && !users.some(item => item.installationId === installationId)) return json(404, { error: 'Device not found' });
      const eligible = users.filter(item => audience === 'all' || audience === 'device' && item.installationId === installationId ||
        audience === 'latest' && isRelease(item) && item.buildNumber >= latestBuild ||
        audience === 'older' && isRelease(item) && item.buildNumber < latestBuild);
      if (!eligible.length) return json(400, { error: 'No devices match this audience' });
      const entry = { id: `message_${randomUUID()}`, title: title.trim(), message: message.trim(), action,
        audience, ...(audience === 'device' ? { installationId } : {}), latestBuild,
        estimatedRecipients: eligible.length, createdAt: new Date().toISOString() };
      await campaigns().setJSON(entry.id, entry);
      return json(201, { success: true, message: entry });
    }
    return json(405, { error: 'Method not allowed' });
  } catch (error) {
    console.error('Inbox API error', error);
    return json(error instanceof SyntaxError || error.message === 'Too large' ? 400 : 500, { error: 'Could not process inbox request' });
  }
};

export const config = { path: ['/api/inbox', '/api/inbox/*'] };
