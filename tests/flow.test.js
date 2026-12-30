// The booking flow end to end, as one story, plus the failure cases around it.
// Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

const t = start();
test.before(() => t.ready);
test.after(() => t.close());
const { call } = t;

test('flow: guest books -> slot no longer offered -> staff sees it -> staff cancels -> slot offered again', async () => {
  const slot = t.makeSlot(4);
  const date = slot.slot_date;
  const offered = async (party) => (await call('GET', `/availability?date=${date}${party ? '&party_size=' + party : ''}`)).json.slots.find(s => s.slot_id === slot.id);

  // 1. the slot is offered, with all 4 seats free
  assert.equal((await offered(4)).seats_left, 4);

  // 2. a guest books all 4 seats
  const phone = t.newPhone();
  const booked = await call('POST', '/bookings', { body: t.guest(slot, { party_size: 4, guest_name: 'Flow Guest', guest_phone: phone }) });
  assert.equal(booked.status, 201);
  const ref = booked.json.reference_code, token = booked.json.manage_token;
  assert.match(ref, /^SR-[A-Z0-9]{6}$/);
  assert.equal(booked.json.status, 'confirmed');

  // 3. the slot is no longer offered: hidden when a party size is asked for, shown as unavailable otherwise
  assert.equal(await offered(1), undefined);
  const plain = await offered();
  assert.equal(plain.seats_left, 0); assert.equal(plain.available, false);
  // and a second guest is refused
  const second = await call('POST', '/bookings', { body: t.guest(slot, { party_size: 1 }) });
  assert.equal(second.status, 409); assert.equal(second.json.error.code, 'SLOT_FULL');

  // 4. staff can find the booking
  const staff = await t.login('sana');
  const found = await call('GET', `/staff/bookings?q=${ref}`, { token: staff });
  assert.equal(found.status, 200); assert.equal(found.json.meta.total, 1);
  const row = found.json.data[0];
  assert.equal(row.reference_code, ref); assert.equal(row.guest_name, 'Flow Guest'); assert.equal(row.party_size, 4);
  assert.equal(row.status, 'confirmed'); assert.equal(row.date, date); assert.equal(row.source, 'online');
  assert.equal((await call('GET', `/staff/bookings?date=${date}&status=confirmed`, { token: staff })).json.data.some(b => b.id === row.id), true);

  // 5. staff cancels it
  const cancelled = await call('POST', `/staff/bookings/${row.id}/status`, { token: staff, body: { status: 'cancelled', reason: 'Guest phoned' } });
  assert.equal(cancelled.status, 200); assert.equal(cancelled.json.status, 'cancelled');
  assert.equal((await call('GET', `/staff/bookings?q=${ref}&status=confirmed`, { token: staff })).json.meta.total, 0);
  assert.equal((await call('GET', `/staff/bookings?q=${ref}&status=cancelled`, { token: staff })).json.meta.total, 1);

  // 6. the guest sees it cancelled, and the seats are back on offer
  assert.equal((await call('GET', `/bookings/${ref}`, { manage: token })).json.status, 'cancelled');
  assert.equal((await offered(4)).seats_left, 4);
  assert.equal(t.seatsBooked(slot.id), 0);
});

test('flow: guest cancels their own booking and the seats return', async () => {
  const slot = t.makeSlot(10);
  const b = await call('POST', '/bookings', { body: t.guest(slot, { party_size: 6 }) });
  assert.equal(t.seatsBooked(slot.id), 6);
  const done = await call('POST', `/bookings/${b.json.reference_code}/cancel`, { manage: b.json.manage_token, body: { reason: 'Plans changed' } });
  assert.equal(done.status, 200); assert.equal(done.json.status, 'cancelled');
  assert.equal(t.seatsBooked(slot.id), 0);
  const again = await call('POST', `/bookings/${b.json.reference_code}/cancel`, { manage: b.json.manage_token });
  assert.equal(again.status, 409);
});

test('slot already taken: simultaneous requests never overbook', async () => {
  const slot = t.makeSlot(4);
  const results = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/bookings', { body: t.guest(slot, { party_size: 2 }) })));
  const ok = results.filter(r => r.status === 201), full = results.filter(r => r.status === 409);
  assert.equal(ok.length, 2); assert.equal(full.length, 4);
  assert.ok(full.every(r => r.json.error.code === 'SLOT_FULL'));
  assert.equal(t.seatsBooked(slot.id), 4);
  assert.equal(t.count(`SELECT COALESCE(SUM(party_size),0) AS n FROM bookings WHERE slot_id = ${slot.id} AND status = 'confirmed'`), 4);
});

test('bad input is rejected with the right status and changes nothing', async () => {
  const slot = t.makeSlot(20);
  const good = () => t.guest(slot);
  const cases = [
    ['empty body', {}, 422], ['party too big', { ...good(), party_size: 13 }, 422], ['party zero', { ...good(), party_size: 0 }, 422],
    ['party as text', { ...good(), party_size: '2' }, 422], ['party fractional', { ...good(), party_size: 2.5 }, 422],
    ['name too short', { ...good(), guest_name: 'A' }, 422], ['name too long', { ...good(), guest_name: 'x'.repeat(81) }, 422],
    ['bad phone', { ...good(), guest_phone: '12345' }, 422], ['bad email', { ...good(), guest_email: 'nope' }, 422],
    ['notes too long', { ...good(), special_requests: 'x'.repeat(301) }, 422], ['slot as text', { ...good(), slot_id: 'abc' }, 422],
    ['null name', { ...good(), guest_name: null }, 422], ['unknown slot', { ...good(), slot_id: 999999 }, 404],
    ['json array', [1, 2], 422], ['broken json', '{"slot_id":', 400],
  ];
  const before = t.count('SELECT COUNT(*) AS n FROM bookings');
  for (const [name, body, status] of cases) {
    const r = await call('POST', '/bookings', { body });
    assert.equal(r.status, status, name);
    assert.ok(r.json.error.code && r.json.error.message && r.json.error.request_id, name + ': error body');
  }
  assert.equal(t.count('SELECT COUNT(*) AS n FROM bookings'), before);
  assert.equal(t.seatsBooked(slot.id), 0);
  const q = await call('GET', '/availability?date=not-a-date'); assert.equal(q.status, 400);
});

test('missing or wrong token is rejected, for guests and for staff', async () => {
  const slot = t.makeSlot(10);
  const b = await call('POST', '/bookings', { body: t.guest(slot) });
  const ref = b.json.reference_code, tok = b.json.manage_token;
  // guest side: no token -> 401, wrong token or unknown code -> 404 (same answer, so codes cannot be guessed)
  for (const [method, url, body] of [['GET', `/bookings/${ref}`], ['PATCH', `/bookings/${ref}`, { party_size: 3 }], ['POST', `/bookings/${ref}/cancel`, {}]]) {
    assert.equal((await call(method, url, { body })).status, 401, method + ' no token');
    assert.equal((await call(method, url, { body, manage: 'wrong-token' })).status, 404, method + ' wrong token');
    assert.equal((await call(method, url.replace(ref, 'SR-AAAAAA'), { body, manage: tok })).status, 404, method + ' unknown code');
  }
  assert.equal((await call('GET', `/bookings/${ref}`, { manage: tok })).status, 200);   // the real token still works
  // staff side
  assert.equal((await call('GET', '/staff/bookings')).status, 401);
  assert.equal((await call('GET', '/staff/bookings', { token: 'not-a-real-token' })).status, 401);
  const id = t.db.prepare('SELECT id FROM bookings WHERE reference_code = ?').get(ref).id;
  assert.equal((await call('POST', `/staff/bookings/${id}/status`, { body: { status: 'cancelled' } })).status, 401);
  assert.equal(t.db.prepare('SELECT status FROM bookings WHERE id = ?').get(id).status, 'confirmed');   // the unauthorised call did nothing
});

test('cancel returns the real cancellation time (regression: it was read in the server\'s local time zone)', async () => {
  const slot = t.makeSlot(4);
  const b = await call('POST', '/bookings', { body: t.guest(slot) });
  const r = await call('POST', `/bookings/${b.json.reference_code}/cancel`, { manage: b.json.manage_token, body: {} });
  const stored = t.db.prepare('SELECT cancelled_at FROM bookings WHERE reference_code = ?').get(b.json.reference_code).cancelled_at;   // SQLite stores UTC
  assert.equal(r.json.cancelled_at, new Date(stored.replace(' ', 'T') + 'Z').toISOString());
  assert.ok(Math.abs(Date.parse(r.json.cancelled_at) - Date.now()) < 60e3, 'cancelled_at should be within a minute of now');
});
