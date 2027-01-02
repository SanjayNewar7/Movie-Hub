import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const stores = new Map();
const getStore = ({ name }) => {
  if (!stores.has(name)) stores.set(name, new Map());
  const data = stores.get(name);
  return {
    get: async key => data.get(key) ?? null,
    setJSON: async (key, value) => { data.set(key, structuredClone(value)); },
    list: async ({ prefix = '' } = {}) => ({ blobs: [...data.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }),
  };
};
mock.module('@netlify/blobs', { namedExports: { getStore } });
process.env.ADMIN_PASSWORD = 'test-admin-password';
const { default: reports } = await import('../netlify/functions/reports.js');
const { default: analytics } = await import('../netlify/functions/analytics.js');
const { default: inbox } = await import('../netlify/functions/inbox.js');
const { default: slideshows } = await import('../netlify/functions/slideshows.js');

const req = (path, method = 'GET', body, authorized = false) => new Request(`https://example.test${path}`, {
  method,
  headers: { ...(authorized ? { Authorization: 'Bearer test-admin-password' } : {}), 'Content-Type': 'application/json' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const read = async response => ({ status: response.status, body: await response.json() });

test('report receipt limits resolution updates to the reporting device', async () => {
  await getStore({ name: 'movies' }).setJSON('movie_abc123', { id: 'movie_abc123', title: 'A Test Movie', genre: 'Action' });
  await getStore({ name: 'movies' }).setJSON('movies_index', [{ id: 'movie_abc123', title: 'A Test Movie', genre: 'Action' }]);
  const created = await read(await reports(req('/api/reports', 'POST', { movieId: 'movie_abc123', type: 'lagging' })));
  assert.equal(created.status, 201);
  assert.match(created.body.receipt, /^[a-f0-9]{64}$/);
  const { id, receipt } = created.body;
  const incorrect = await read(await reports(req('/api/reports/updates', 'POST', { receipts: [{ id, receipt: 'a'.repeat(64) }] })));
  assert.deepEqual(incorrect.body.updates, []);
  const before = await read(await reports(req('/api/reports/updates', 'POST', { receipts: [{ id, receipt }] })));
  assert.deepEqual(before.body.updates, []);
  const patched = await read(await reports(req(`/api/reports/${id}`, 'PATCH', { status: 'resolved' }, true)));
  assert.equal(patched.status, 200);
  assert.equal('receiptHash' in patched.body.report, false);
  const after = await read(await reports(req('/api/reports/updates', 'POST', { receipts: [{ id, receipt }] })));
  assert.equal(after.body.updates[0].movieId, 'movie_abc123');
  const admin = await read(await reports(req('/api/reports', 'GET', undefined, true)));
  assert.equal('receiptHash' in admin.body.reports[0], false);
});

test('activity events are idempotent and dashboard respects authentication and time filters', async () => {
  const installationId = 'install_A123456789012345';
  const heartbeat = { installationId, eventId: 'event_A1234567890123456', event: 'heartbeat', seconds: 60 };
  assert.equal((await analytics(req('/api/analytics', 'POST', heartbeat))).status, 200);
  assert.equal((await analytics(req('/api/analytics', 'POST', heartbeat))).status, 200);
  assert.equal((await analytics(req('/api/analytics', 'POST', { installationId, eventId: 'event_B1234567890123456', event: 'watch', movieId: 'movie_abc123' }))).status, 200);
  assert.equal((await analytics(req('/api/analytics?days=1'))).status, 401);
  const data = await read(await analytics(req('/api/analytics?days=1', 'GET', undefined, true)));
  assert.equal(data.status, 200);
  assert.equal(data.body.activeInstalls, 1);
  assert.equal(data.body.newInstalls, 1);
  assert.equal(data.body.watchStarts, 1);
  assert.equal(data.body.topGenres[0].title, 'Action');
  assert.equal(data.body.totalHours, 0); // 60 seconds rounds to one decimal hour.
  await reports(req('/api/reports/likes', 'POST', { installationId, movieIds: ['movie_abc123'] }));
  const likes = await read(await analytics(req('/api/analytics?days=1&likesDays=1', 'GET', undefined, true)));
  assert.equal(likes.body.mostLiked[0].count, 1);
});

test('device inbox separates users and filters latest versus older app versions', async () => {
  const oldId = 'old_device_123456789012345';
  const newId = 'new_device_123456789012345';
  const register = async (installationId, buildNumber) => read(await inbox(req('/api/inbox/register', 'POST', {
    installationId, versionName: '1.0.0', buildNumber,
  })));
  const old = await register(oldId, 11);
  const current = await register(newId, 12);
  assert.equal(old.status, 200);
  assert.notEqual(old.body.user.username, current.body.user.username);
  assert.match(old.body.user.username, /^Viewer-[A-F0-9]{12}$/);
  assert.equal((await register(oldId, 11)).status, 401);
  const users = await read(await inbox(req('/api/inbox/users?filter=older', 'GET', undefined, true)));
  assert.equal(users.body.total, 1);
  assert.equal(users.body.users[0].installationId, oldId);
  assert.equal(users.body.latestBuild, 12);
  assert.equal((await inbox(req('/api/inbox/send', 'POST', {
    audience: 'all', title: 'Unauthorized', message: 'This must not be sent.', action: 'home',
  }))).status, 401);
  const sent = await read(await inbox(req('/api/inbox/send', 'POST', {
    audience: 'older', title: 'New version available', message: 'Update Movie Hub for the latest movies.', action: 'store',
  }, true)));
  assert.equal(sent.status, 201);
  const poll = async (installationId, token) => read(await inbox(req('/api/inbox/poll', 'POST', { installationId, token })));
  assert.equal((await poll(newId, current.body.token)).body.messages.length, 0);
  assert.equal((await poll(oldId, '0'.repeat(64))).status, 401);
  const oldPoll = await poll(oldId, old.body.token);
  assert.equal(oldPoll.body.messages.length, 1);
  assert.equal(oldPoll.body.messages[0].action, 'store');
  await inbox(req('/api/inbox/ack', 'POST', { installationId: oldId, token: old.body.token, ids: [sent.body.message.id] }));
  assert.equal((await poll(oldId, old.body.token)).body.messages.length, 0);
  const direct = await read(await inbox(req('/api/inbox/send', 'POST', {
    audience: 'device', installationId: newId, title: 'Your movie pick', message: 'Take a look tonight.', action: 'movies',
  }, true)));
  assert.equal(direct.status, 201);
  assert.equal((await poll(oldId, old.body.token)).body.messages.length, 0);
  assert.equal((await poll(newId, current.body.token)).body.messages[0].id, direct.body.message.id);
});

test('debug installs stay visible but do not define the current release', async () => {
  const debugId = 'debug_device_12345678901234';
  const registered = await read(await inbox(req('/api/inbox/register', 'POST', {
    installationId: debugId, versionName: '1.0.0', buildNumber: 99, distribution: 'debug',
  })));
  assert.equal(registered.status, 200);
  assert.equal(registered.body.user.distribution, 'debug');
  assert.equal((await read(await inbox(req('/api/inbox/users?filter=debug', 'GET', undefined, true)))).body.total, 1);
  const configured = await read(await inbox(req('/api/inbox/version', 'POST', {
    versionName: '1.0.0', buildNumber: 12,
  }, true)));
  assert.equal(configured.body.version.buildNumber, 12);
  const latest = await read(await inbox(req('/api/inbox/users?filter=latest', 'GET', undefined, true)));
  assert.equal(latest.body.latestBuild, 12);
  assert.equal(latest.body.users.some(user => user.installationId === debugId), false);
  const older = await read(await inbox(req('/api/inbox/users?filter=older', 'GET', undefined, true)));
  assert.equal(older.body.users.some(user => user.installationId === debugId), false);
});

test('slideshow templates target an audience and fall back to automatic', async () => {
  const id = 'slide_user_123456789012345';
  const oldId = 'older_user_12345678901234';
  const installs = getStore({ name: 'app-installations' });
  await installs.setJSON(id, { installationId: id, firstSeenAt: new Date().toISOString() });
  await installs.setJSON(oldId, { installationId: oldId, firstSeenAt: new Date(Date.now() - 40 * 86400000).toISOString() });
  const current = async path => read(await slideshows(req(`/api/slideshows/current?installationId=${path}`)));
  assert.equal((await current(id)).body.mode, 'default');
  assert.equal((await slideshows(req('/api/slideshows'))).status, 401);
  const saved = await read(await slideshows(req('/api/slideshows/template', 'POST', {
    title: 'Weekend picks', movieIds: ['movie_abc123'],
  }, true)));
  assert.equal(saved.status, 200);
  assert.equal((await current(id)).body.mode, 'default');
  assert.equal((await slideshows(req('/api/slideshows/activate', 'POST', {
    audience: 'new7', templateId: saved.body.template.id,
  }, true))).status, 200);
  const selected = await current(id);
  assert.equal(selected.body.title, 'Weekend picks');
  assert.equal(selected.body.movies[0].id, 'movie_abc123');
  assert.equal((await current(oldId)).body.mode, 'default');
  const broad = await read(await slideshows(req('/api/slideshows/template', 'POST', {
    title: 'All viewers', movieIds: ['movie_abc123'],
  }, true)));
  await slideshows(req('/api/slideshows/activate', 'POST', { audience: 'all', templateId: broad.body.template.id }, true));
  assert.equal((await current(oldId)).body.title, 'All viewers');
  await getStore({ name: 'audience-activity' }).setJSON(oldId, {
    days: { [new Date().toISOString().slice(0, 10)]: 4 * 3600 },
  });
  await slideshows(req('/api/slideshows/activate', 'POST', { audience: 'highly_active', templateId: saved.body.template.id }, true));
  assert.equal((await current(oldId)).body.title, 'Weekend picks');
  assert.equal((await current(id)).body.title, 'Weekend picks'); // New-user priority.
  assert.equal((await slideshows(req('/api/slideshows/activate', 'POST', {
    audience: 'new7', templateId: null,
  }, true))).status, 200);
  assert.equal((await current(id)).body.title, 'All viewers');
  await slideshows(req('/api/slideshows/activate', 'POST', { audience: 'new28', templateId: saved.body.template.id }, true));
  assert.equal((await current(id)).body.title, 'Weekend picks'); // Under 7 days also matches under 28.
});
