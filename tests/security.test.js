// Security regression tests. Each section matches an item in docs/SECURITY_REVIEW.md.
// Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { execFileSync } = require('child_process');
const { start } = require('./helpers');

const t = start();
test.before(() => t.ready);
test.after(() => t.close());
const { call } = t;
const row = ref => t.db.prepare('SELECT * FROM bookings WHERE reference_code = ?').get(ref);
const book = async (slot, extra) => (await call('POST', '/bookings', { body: t.guest(slot, extra) })).json;

// ---------------------------------------------------------------- A. Authorisation
test('A1 authorisation: every staff route rejects a missing, malformed or unknown token', async () => {
  const routes = [['POST', '/staff/auth/logout'], ['GET', '/staff/me'], ['GET', '/staff/bookings'], ['GET', '/staff/bookings/:id'], ['POST', '/staff/bookings', {}],
    ['PATCH', '/staff/bookings/:id', { party_size: 2 }], ['POST', '/staff/bookings/:id/status', { status: 'cancelled' }], ['GET', '/staff/users']];
  // Guard: if someone adds a staff route and forgets to list it here, this test fails.
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'staff.js'), 'utf8');
  const declared = [...source.matchAll(/r\.(get|post|patch|put|delete)\('([^']+)'/g)].map(m => `${m[1].toUpperCase()} /staff${m[2]}`).filter(s => s !== 'POST /staff/auth/login');
  const tested = routes.map(([m, u]) => `${m} ${u}`);
  assert.deepEqual([...declared].sort(), [...tested].sort(), 'staff routes in the source and in this test must match');

  const bad = [{}, { Authorization: 'Bearer' }, { Authorization: 'Bearer abc' }, { Authorization: 'Basic Zm9vOmJhcg==' }, { Authorization: 'bearer ' + 'a'.repeat(64) }, { Authorization: 'Bearer ' + 'a'.repeat(64) }];
  for (const [m, u, body] of routes) for (const headers of bad) {
    const r = await call(m, u.replace(':id', '1'), { body, headers });
    assert.equal(r.status, 401, `${m} ${u} ${JSON.stringify(headers)}`);
    assert.equal(r.json.error.code, 'UNAUTHORIZED');
  }
  // a guest manage token is not a staff token, and a staff token is not a guest manage token
  const slot = t.makeSlot(4); const b = await book(slot);
  assert.equal((await call('GET', '/staff/bookings', { token: b.manage_token })).status, 401);
  assert.equal((await call('GET', `/bookings/${b.reference_code}`, { manage: await t.login('sana') })).status, 404);
});

test('A2 authorisation: roles are enforced (admin-only route)', async () => {
  for (const who of ['sana', 'bilal']) assert.equal((await call('GET', '/staff/users', { token: await t.login(who) })).status, 403, who);
  assert.equal((await call('GET', '/staff/users', { token: await t.login('ayesha') })).status, 200);
});

test('A3 authorisation: deactivated staff and expired sessions are locked out immediately', async () => {
  const tok = await t.login('bilal');
  assert.equal((await call('GET', '/staff/me', { token: tok })).status, 200);
  t.db.prepare("UPDATE staff_users SET is_active = 0 WHERE email = 'bilal@spiceroute.example'").run();
  assert.equal((await call('GET', '/staff/me', { token: tok })).status, 401);                 // existing token stops working
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: 'bilal@spiceroute.example', password: 'ChangeMe123!' } })).status, 401);
  const tok2 = await t.login('sana');
  t.db.prepare("UPDATE staff_sessions SET expires_at = '2020-01-01T00:00:00.000Z'").run();
  assert.equal((await call('GET', '/staff/me', { token: tok2 })).status, 401);
});

test('A4 authorisation: a guest token only opens its own booking', async () => {
  const slot = t.makeSlot(10); const a = await book(slot), b = await book(slot);
  assert.equal((await call('GET', `/bookings/${b.reference_code}`, { manage: a.manage_token })).status, 404);
  assert.equal((await call('POST', `/bookings/${b.reference_code}/cancel`, { manage: a.manage_token })).status, 404);
  assert.equal(row(b.reference_code).status, 'confirmed');
});
