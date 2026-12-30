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

// ---------------------------------------------------------------- B. Mass assignment
const SERVER_FIELDS = { status: 'seated', source: 'walk_in', created_by: 1, id: 99999, reference_code: 'SR-HACKED', manage_token_hash: 'x', table_id: 1,
  cancelled_at: '2020-01-01', cancel_reason: 'x', is_sample: 1, seats_booked: 0, created_at: '2000-01-01', updated_at: '2000-01-01' };

test('B1 mass assignment: guests cannot set server-controlled fields when creating a booking', async () => {
  const slot = t.makeSlot(50);
  const before = t.count('SELECT COUNT(*) AS n FROM bookings');
  for (const [k, v] of Object.entries(SERVER_FIELDS)) {
    const r = await call('POST', '/bookings', { body: t.guest(slot, { [k]: v }) });
    assert.equal(r.status, 422, k); assert.ok(r.json.error.details.some(d => d.field === k), k);
  }
  assert.equal(t.count('SELECT COUNT(*) AS n FROM bookings'), before);
  const ok = await book(slot);                                           // the stored row got server values, not client ones
  const stored = row(ok.reference_code);
  assert.equal(stored.source, 'online'); assert.equal(stored.created_by, null); assert.equal(stored.status, 'confirmed'); assert.equal(stored.is_sample, 0);
});

test('B2 mass assignment: names that exist on every JavaScript object are rejected as unknown fields', async () => {
  const slot = t.makeSlot(50);
  const base = t.guest(slot);
  for (const key of ['constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
    const r = await call('POST', '/bookings', { body: { ...base, [key]: 1 } });
    assert.equal(r.status, 422, key); assert.ok(r.json.error.details.some(d => d.field === key), key);
  }
  const proto = JSON.stringify(base).slice(0, -1) + ',"__proto__":{"status":"seated"}}';          // JSON.parse makes this an own key
  const r = await call('POST', '/bookings', { body: proto });
  assert.equal(r.status, 422); assert.ok(r.json.error.details.some(d => d.field === '__proto__'));
  assert.equal(({}).status, undefined);                                                           // nothing leaked into Object.prototype
});

test('B3 mass assignment: guests cannot change protected fields when updating a booking', async () => {
  const slot = t.makeSlot(50); const b = await book(slot);
  const before = row(b.reference_code);
  for (const [k, v] of Object.entries({ ...SERVER_FIELDS, guest_name: 'Someone Else', guest_phone: '03001112222' })) {
    const r = await call('PATCH', `/bookings/${b.reference_code}`, { manage: b.manage_token, body: { [k]: v } });
    assert.equal(r.status, 422, k);
  }
  assert.deepEqual(row(b.reference_code), before);
  assert.equal((await call('PATCH', `/bookings/${b.reference_code}`, { manage: b.manage_token, body: { party_size: 3, special_requests: 'Quiet table' } })).status, 200);   // allowed fields still work
});

test('B4 mass assignment: staff cannot overwrite identity, status or ownership fields through edit or create', async () => {
  const staff = await t.login('sana'); const slot = t.makeSlot(50); const b = await book(slot);
  const id = row(b.reference_code).id, before = row(b.reference_code);
  const forbiddenOnEdit = { ...SERVER_FIELDS }; delete forbiddenOnEdit.table_id;                  // table_id is a legitimate staff edit
  for (const [k, v] of Object.entries(forbiddenOnEdit)) assert.equal((await call('PATCH', `/staff/bookings/${id}`, { token: staff, body: { [k]: v } })).status, 422, 'edit ' + k);
  assert.deepEqual(row(b.reference_code), before);
  for (const [k, v] of Object.entries({ status: 'completed', created_by: 1, reference_code: 'SR-HACKED', manage_token_hash: 'x', id: 5 }))
    assert.equal((await call('POST', '/staff/bookings', { token: staff, body: { slot_id: slot.id, party_size: 2, source: 'walk_in', guest_name: 'Walk In', [k]: v } })).status, 422, 'create ' + k);
  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { token: staff, body: { status: 'cancelled', party_size: 99 } })).status, 422);
  const made = await call('POST', '/staff/bookings', { token: staff, body: { slot_id: slot.id, party_size: 2, source: 'walk_in', guest_name: 'Walk In' } });
  assert.equal(made.status, 201); assert.equal(made.json.created_by, 3);                          // taken from the token (Sana is staff id 3), never from the body
});

// ---------------------------------------------------------------- C. Unhandled database error
test('C1 robustness: removing a phone number is a clean 422 on online bookings, never a 500', async () => {
  const staff = await t.login('sana'); const slot = t.makeSlot(50); const b = await book(slot);
  const id = row(b.reference_code).id;
  const r = await call('PATCH', `/staff/bookings/${id}`, { token: staff, body: { guest_phone: null } });
  assert.equal(r.status, 422); assert.ok(r.json.error.details.some(d => d.field === 'guest_phone'));
  assert.equal(row(b.reference_code).guest_phone, '+' + '92' + b.guest_phone.slice(3));
  const walk = await call('POST', '/staff/bookings', { token: staff, body: { slot_id: slot.id, party_size: 2, source: 'walk_in', guest_name: 'Walk In', guest_phone: '03005550001' } });
  const cleared = await call('PATCH', `/staff/bookings/${walk.json.id}`, { token: staff, body: { guest_phone: null } });
  assert.equal(cleared.status, 200); assert.equal(cleared.json.guest_phone, null);                // allowed for walk-ins
});
