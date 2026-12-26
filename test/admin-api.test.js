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
