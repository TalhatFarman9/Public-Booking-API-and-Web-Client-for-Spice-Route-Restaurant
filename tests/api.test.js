// End-to-end tests: start the real app on a temporary database and call it with fetch.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spice-'));
process.env.DB_FILE = path.join(dir, 'test.db');
for (const s of ['migrate.js', 'seed.js']) execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', s)], { env: process.env, stdio: 'ignore' });

const { createApp } = require('../src/app');
const { db } = require('../src/db');
const { todayKarachi, addDays } = require('../src/time');

const logs = [];
const big = { general: { windowMs: 1e3, max: 1e6 }, createBooking: { windowMs: 1e3, max: 1e6 }, login: { windowMs: 1e3, max: 1e6 } };
let server, base;
test.before(async () => {
  server = createApp({ limits: big, logger: { info: l => logs.push(l), warn: l => logs.push(l), error: l => logs.push(l) } }).listen(0);
  await new Promise(r => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
test.after(() => { server.close(); });

const call = async (method, url, { body, headers = {}, token, manage } = {}) => {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  if (manage) h['X-Manage-Token'] = manage;
  const res = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
};
const login = async email => (await call('POST', '/staff/auth/login', { body: { email: `${email}@spiceroute.example`, password: 'ChangeMe123!' } })).json.token;

// a roomy seating at least 3 days away, and fresh phone numbers
const roomy = () => db.prepare(`SELECT * FROM availability_slots WHERE slot_date >= ? AND is_closed = 0 AND seats_total - seats_booked >= 20 ORDER BY slot_date, start_time`).get(addDays(todayKarachi(), 3));
let phoneN = 1000;
const newPhone = () => `0300000${++phoneN}`;
const guest = (slot, extra = {}) => ({ slot_id: slot.id, party_size: 2, guest_name: 'Test Guest', guest_phone: newPhone(), ...extra });

test('health and unknown routes', async () => {
  const r = await fetch(base.replace('/api/v1', '/health'));
  assert.equal(r.status, 200);
  const n = await call('GET', '/nope');
  assert.equal(n.status, 404); assert.equal(n.json.error.code, 'NOT_FOUND');
});

test('web client is served by the same server, with a strict CSP', async () => {
  const root = base.replace('/api/v1', '');
  for (const [url, needle] of [['/', 'Book a table'], ['/staff', 'Staff sign in'], ['/js/guest.js', 'loadSlots'], ['/css/app.css', '--green']]) {
    const r = await fetch(root + url);
    assert.equal(r.status, 200, url);
    assert.ok((await r.text()).includes(needle), url);
  }
  const home = await fetch(root + '/');
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  const miss = await fetch(root + '/nope.html');
  assert.equal(miss.status, 404); assert.equal((await miss.json()).error.code, 'NOT_FOUND');
});

test('availability: success and every bad input', async () => {
  const slot = roomy();
  const ok = await call('GET', `/availability?date=${slot.slot_date}`);
  assert.equal(ok.status, 200);
  assert.ok(ok.json.slots.find(s => s.slot_id === slot.id));
  assert.equal((await call('GET', '/availability')).status, 400);
  assert.equal((await call('GET', '/availability?date=20-12-2026')).status, 400);
  assert.equal((await call('GET', '/availability?date=2026-02-31')).status, 400);
  assert.equal((await call('GET', `/availability?date=${slot.slot_date}&party_size=abc`)).status, 400);
  assert.equal((await call('GET', `/availability?date=${slot.slot_date}&party_size=13`)).status, 422);
  assert.equal((await call('GET', `/availability?date=${addDays(todayKarachi(), -1)}`)).status, 422);
  assert.equal((await call('GET', `/availability?date=${addDays(todayKarachi(), 61)}`)).status, 422);
});

test('guest booking life cycle: create, view, edit, cancel', async () => {
  const slot = roomy();
  const before = db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(slot.id).seats_booked;
  const c = await call('POST', '/bookings', { body: guest(slot, { party_size: 3, guest_phone: '0300 000-2001', special_requests: 'Window seat' }) });
  assert.equal(c.status, 201);
  assert.match(c.json.reference_code, /^SR-[A-Z0-9]{6}$/);
  assert.equal(c.json.guest_phone, '+923000002001');                      // normalised
  assert.ok(c.headers.get('location').endsWith(c.json.reference_code));
  const ref = c.json.reference_code, tok = c.json.manage_token;
  assert.equal(db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(slot.id).seats_booked, before + 3);
  const row = db.prepare('SELECT manage_token_hash FROM bookings WHERE reference_code = ?').get(ref);
  assert.notEqual(row.manage_token_hash, tok);                             // only a hash is stored

  assert.equal((await call('GET', `/bookings/${ref}`)).status, 401);       // no token
  assert.equal((await call('GET', `/bookings/${ref}`, { manage: 'wrong' })).status, 404);
  assert.equal((await call('GET', '/bookings/SR-ZZZZZZ', { manage: tok })).status, 404);
  const v = await call('GET', `/bookings/${ref}`, { manage: tok });
  assert.equal(v.status, 200); assert.equal(v.json.party_size, 3); assert.equal('manage_token' in v.json, false);

  const e = await call('PATCH', `/bookings/${ref}`, { manage: tok, body: { party_size: 5 } });
  assert.equal(e.status, 200); assert.equal(e.json.party_size, 5);
  assert.equal(db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(slot.id).seats_booked, before + 5);
  assert.equal((await call('PATCH', `/bookings/${ref}`, { manage: tok, body: { guest_name: 'Someone Else' } })).status, 422);  // not editable online
  assert.equal((await call('PATCH', `/bookings/${ref}`, { manage: tok, body: {} })).status, 422);

  const x = await call('POST', `/bookings/${ref}/cancel`, { manage: tok, body: { reason: 'Plans changed' } });
  assert.equal(x.status, 200); assert.equal(x.json.status, 'cancelled');
  assert.equal(db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(slot.id).seats_booked, before);   // seats freed
  assert.equal((await call('POST', `/bookings/${ref}/cancel`, { manage: tok })).status, 409);
  assert.equal((await call('PATCH', `/bookings/${ref}`, { manage: tok, body: { party_size: 2 } })).status, 409);
});

test('create booking: validation errors list every bad field', async () => {
  const slot = roomy();
  const r = await call('POST', '/bookings', { body: { slot_id: 'x', party_size: 13, guest_name: 'A', guest_phone: '12345', guest_email: 'nope', extra: 1 } });
  assert.equal(r.status, 422);
  assert.equal(r.json.error.code, 'VALIDATION_FAILED');
  const fields = r.json.error.details.map(d => d.field).sort();
  assert.deepEqual(fields, ['extra', 'guest_email', 'guest_name', 'guest_phone', 'party_size', 'slot_id']);
  assert.equal((await call('POST', '/bookings', { body: {} })).status, 422);
  assert.equal((await call('POST', '/bookings', { body: guest(slot, { party_size: '2' }) })).status, 422);   // string, not integer
  assert.equal((await call('POST', '/bookings', { body: guest(slot, { party_size: 0 }) })).status, 422);
  const bad = await call('POST', '/bookings', { body: '{"slot_id": ' });
  assert.equal(bad.status, 400); assert.equal(bad.json.error.code, 'INVALID_JSON');
  assert.equal((await call('POST', '/bookings', { body: '[1,2]' })).status, 422);   // valid JSON, wrong shape
});

test('create booking: missing slot, duplicate, full, closed and cutoff', async () => {
  const slot = roomy();
  assert.equal((await call('POST', '/bookings', { body: guest({ id: 999999 }) })).status, 404);

  const phone = newPhone();
  assert.equal((await call('POST', '/bookings', { body: guest(slot, { guest_phone: phone }) })).status, 201);
  const dup = await call('POST', '/bookings', { body: guest(slot, { guest_phone: phone }) });
  assert.equal(dup.status, 409); assert.equal(dup.json.error.code, 'DUPLICATE_BOOKING');

  const far = addDays(todayKarachi(), 30);
  db.prepare("INSERT INTO availability_slots (slot_date, start_time, end_time, seats_total) VALUES (?, '20:00', '21:30', 4)").run(far);
  const small = db.prepare("SELECT * FROM availability_slots WHERE slot_date = ? AND start_time = '20:00'").get(far);
  assert.equal((await call('POST', '/bookings', { body: guest(small, { party_size: 4 }) })).status, 201);
  const full = await call('POST', '/bookings', { body: guest(small, { party_size: 1 }) });
  assert.equal(full.status, 409); assert.equal(full.json.error.code, 'SLOT_FULL');

  db.prepare('UPDATE availability_slots SET is_closed = 1 WHERE id = ?').run(small.id);
  assert.equal((await call('POST', '/bookings', { body: guest(small, { party_size: 1 }) })).json.error.code, 'SLOT_CLOSED');

  const soon = new Date(Date.now() + 5 * 3600e3 + 3600e3).toISOString();           // one hour from now, Karachi clock
  const d = soon.slice(0, 10), t = soon.slice(11, 16);
  db.prepare('INSERT OR IGNORE INTO availability_slots (slot_date, start_time, end_time, seats_total) VALUES (?,?,?,56)').run(d, t, '23:59');
  db.prepare('UPDATE availability_slots SET is_closed = 0, seats_total = 56 WHERE slot_date = ? AND start_time = ?').run(d, t);
  const near = db.prepare('SELECT * FROM availability_slots WHERE slot_date = ? AND start_time = ?').get(d, t);
  const cut = await call('POST', '/bookings', { body: guest(near) });
  assert.equal(cut.status, 409); assert.equal(cut.json.error.code, 'BOOKING_CUTOFF_PASSED');
});

test('staff auth: login, hashed passwords, token required, logout', async () => {
  const hash = db.prepare("SELECT password_hash FROM staff_users WHERE email = 'ayesha@spiceroute.example'").get().password_hash;
  assert.ok(hash.startsWith('scrypt$')); assert.ok(!hash.includes('ChangeMe123!'));

  assert.equal((await call('GET', '/staff/bookings')).status, 401);
  assert.equal((await call('GET', '/staff/bookings', { token: 'abc123' })).status, 401);
  assert.equal((await call('GET', '/staff/bookings', { headers: { Authorization: 'Basic xyz' } })).status, 401);
  assert.equal((await call('POST', '/staff/bookings/1/status', { body: { status: 'seated' } })).status, 401);

  const wrong = await call('POST', '/staff/auth/login', { body: { email: 'ayesha@spiceroute.example', password: 'nope' } });
  assert.equal(wrong.status, 401); assert.equal(wrong.json.error.code, 'INVALID_CREDENTIALS');
  const unknown = await call('POST', '/staff/auth/login', { body: { email: 'ghost@spiceroute.example', password: 'nope' } });
  assert.equal(unknown.json.error.message, wrong.json.error.message);                // same message: no user enumeration
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: 'a@b.c' } })).status, 422);

  const token = await login('ayesha');
  const me = await call('GET', '/staff/me', { token });
  assert.equal(me.status, 200); assert.equal(me.json.role, 'admin');
  const stored = db.prepare('SELECT token_hash FROM staff_sessions').all().map(r => r.token_hash);
  assert.ok(!stored.includes(token));                                                 // only the hash is in the database
  assert.equal((await call('POST', '/staff/auth/logout', { token })).status, 204);
  assert.equal((await call('GET', '/staff/me', { token })).status, 401);

  db.prepare("UPDATE staff_users SET is_active = 0 WHERE email = 'usman@spiceroute.example'").run();
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: 'usman@spiceroute.example', password: 'ChangeMe123!' } })).status, 401);
});

test('staff role check: only admin can list users', async () => {
  const host = await login('sana'), admin = await login('ayesha');
  const no = await call('GET', '/staff/users', { token: host });
  assert.equal(no.status, 403); assert.equal(no.json.error.code, 'FORBIDDEN');
  const yes = await call('GET', '/staff/users', { token: admin });
  assert.equal(yes.status, 200);
  assert.ok(yes.json.data.every(u => !('password_hash' in u)));
});

test('staff bookings: list filters, errors, get, edit, status flow', async () => {
  const token = await login('sana');
  const slot = roomy();
  const list = await call('GET', `/staff/bookings?date=${slot.slot_date}&per_page=5`, { token });
  assert.equal(list.status, 200); assert.ok(list.json.meta.total >= 0); assert.ok(list.json.data.length <= 5);
  for (const q of ['date=bad', 'status=lol', 'source=x', 'page=0', 'per_page=500', 'slot_id=abc']) {
    const r = await call('GET', `/staff/bookings?${q}`, { token });
    assert.equal(r.status, 400, q); assert.equal(r.json.error.code, 'INVALID_QUERY');
  }
  assert.equal((await call('GET', '/staff/bookings/999999', { token })).status, 404);
  assert.equal((await call('GET', '/staff/bookings/abc', { token })).status, 400);

  const c = await call('POST', '/staff/bookings', { token, body: { slot_id: slot.id, party_size: 6, source: 'walk_in', guest_name: 'Walk In Family' } });
  assert.equal(c.status, 201); assert.equal(c.json.source, 'walk_in'); assert.equal(c.json.guest_phone, null);
  const id = c.json.id;
  assert.equal((await call('POST', '/staff/bookings', { token, body: { slot_id: slot.id, party_size: 2, source: 'phone', guest_name: 'No Phone' } })).status, 422);
  assert.equal((await call('POST', '/staff/bookings', { token, body: { slot_id: slot.id, party_size: 2, source: 'online', guest_name: 'Nope' } })).status, 422);

  const p = await call('PATCH', `/staff/bookings/${id}`, { token, body: { guest_name: 'Walk In Family Khan', guest_phone: newPhone() } });
  assert.equal(p.status, 200); assert.equal(p.json.guest_name, 'Walk In Family Khan');
  assert.equal((await call('PATCH', `/staff/bookings/${id}`, { token, body: { status: 'seated' } })).status, 422);   // status has its own endpoint

  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { token, body: { status: 'flying' } })).status, 422);
  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { token, body: { status: 'completed' } })).json.error.code, 'INVALID_TRANSITION');
  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { token, body: { status: 'seated' } })).status, 422);  // needs a table
  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { token, body: { status: 'seated', table_id: 1 } })).json.error.code, 'TABLE_TOO_SMALL');  // T01 seats 2
  const seated = await call('POST', `/staff/bookings/${id}/status`, { token, body: { status: 'seated', table_id: 13 } });
  assert.equal(seated.status, 200); assert.equal(seated.json.table.label, 'T13');
  const other = await call('POST', '/staff/bookings', { token, body: { slot_id: slot.id, party_size: 3, source: 'walk_in', guest_name: 'Second Party', table_id: 13 } });
  assert.equal(other.status, 409); assert.equal(other.json.error.code, 'TABLE_TAKEN');
  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { token, body: { status: 'completed' } })).json.status, 'completed');
  assert.equal((await call('PATCH', `/staff/bookings/${id}`, { token, body: { party_size: 2 } })).json.error.code, 'BOOKING_NOT_EDITABLE');
  const one = await call('GET', `/staff/bookings/${id}`, { token });
  assert.deepEqual(one.json.history.map(h => h.to_status), ['confirmed', 'seated', 'completed']);

  // staff cancel frees seats
  const s2 = await call('POST', '/staff/bookings', { token, body: { slot_id: slot.id, party_size: 4, source: 'phone', guest_phone: newPhone(), guest_name: 'Phone Guest' } });
  const seatsBefore = db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(slot.id).seats_booked;
  await call('POST', `/staff/bookings/${s2.json.id}/status`, { token, body: { status: 'cancelled', reason: 'Guest called' } });
  assert.equal(db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(slot.id).seats_booked, seatsBefore - 4);
});

test('request id: generated, echoed, in error bodies and in logs', async () => {
  const r = await call('GET', '/staff/bookings');
  const id = r.headers.get('x-request-id');
  assert.ok(id); assert.equal(r.json.error.request_id, id);
  assert.ok(logs.some(l => l.request_id === id && l.status === 401 && l.error_code === 'UNAUTHORIZED'));
  const mine = await call('GET', '/staff/bookings', { headers: { 'X-Request-Id': 'trace-me-123' } });
  assert.equal(mine.headers.get('x-request-id'), 'trace-me-123');
  const evil = await call('GET', '/staff/bookings', { headers: { 'X-Request-Id': 'bad id with spaces' } });
  assert.notEqual(evil.headers.get('x-request-id'), 'bad id with spaces');
});

test('rate limit returns 429 with Retry-After', async () => {
  const app = createApp({ limits: { login: { windowMs: 60e3, max: 2 } }, logger: { info() {}, warn() {}, error() {} } });
  const s = app.listen(0); await new Promise(r => s.on('listening', r));
  const url = `http://127.0.0.1:${s.address().port}/api/v1/staff/auth/login`;
  const hit = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.c', password: 'x' }) });
  assert.equal((await hit()).status, 401); assert.equal((await hit()).status, 401);
  const third = await hit();
  assert.equal(third.status, 429); assert.ok(third.headers.get('retry-after'));
  assert.equal((await third.json()).error.code, 'RATE_LIMITED');
  s.close();
});
