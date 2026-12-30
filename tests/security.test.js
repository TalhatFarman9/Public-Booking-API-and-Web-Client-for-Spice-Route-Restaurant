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

// ---------------------------------------------------------------- D. Injection through search and filters
test('D1 injection: SQL in the staff search box is treated as plain text', async () => {
  const staff = await t.login('sana'); const bookings = () => t.count('SELECT COUNT(*) AS n FROM bookings'), n0 = bookings();
  const hashes = t.db.prepare('SELECT password_hash FROM staff_users').all().map(r => r.password_hash);
  const payloads = [`' OR '1'='1`, `' OR 1=1 --`, `"; DROP TABLE bookings; --`, `%' UNION SELECT password_hash FROM staff_users --`, `\\`, `[`, `x' ESCAPE 'x`];
  for (const q of payloads) {
    const r = await call('GET', `/staff/bookings?q=${encodeURIComponent(q)}`, { token: staff });
    assert.equal(r.status, 200, q); assert.equal(r.json.meta.total, 0, 'no row should match ' + JSON.stringify(q));
    for (const h of hashes) assert.ok(!r.text.includes(h));
  }
  assert.equal(bookings(), n0);
});

test('D2 injection: LIKE wildcards typed in search are matched literally', async () => {
  const staff = await t.login('sana');
  for (const q of ['%', '_', 'SR-%', '%%', '_ _']) assert.equal((await call('GET', `/staff/bookings?q=${encodeURIComponent(q)}`, { token: staff })).json.meta.total, 0, q);
  const slot = t.makeSlot(50); const b = await book(slot, { guest_name: '100% Real_Name' });
  assert.equal((await call('GET', `/staff/bookings?q=${encodeURIComponent('100% Real_')}`, { token: staff })).json.meta.total, 1);
  assert.equal((await call('GET', `/staff/bookings?q=${encodeURIComponent('100X Real')}`, { token: staff })).json.meta.total, 0);
  assert.equal((await call('GET', `/staff/bookings?q=${b.reference_code}`, { token: staff })).json.meta.total, 1);
});

test('D3 injection: every filter and path parameter is validated before it reaches the database', async () => {
  const staff = await t.login('sana');
  const bad = ["status=confirmed' OR '1'='1", "source=x'--", "date=2026-12-26' OR 1=1", "from=1;DROP TABLE bookings", "to=2026-13-45", "slot_id=1 OR 1=1", "slot_id=1;DROP",
    "page=1 OR 1=1", "page=0", "per_page=-1", "per_page=1e3", "per_page=101", "status[]=confirmed", "q[$ne]=x", "date[$gt]=2020-01-01", "status=confirmed&status=seated", "q=" + 'a'.repeat(61), "q=" + encodeURIComponent('a\u0000b'), "q=" + encodeURIComponent('a\u0007b')];
  for (const qs of bad) {
    const r = await call('GET', `/staff/bookings?${qs}`, { token: staff });
    assert.equal(r.status, 400, qs); assert.equal(r.json.error.code, 'INVALID_QUERY', qs);
  }
  for (const id of ["1 OR 1=1", "1;DROP", "-1", "1.5", "0x1", "9999999999"]) assert.equal((await call('GET', `/staff/bookings/${encodeURIComponent(id)}`, { token: staff })).status, 400, id);
  for (const qs of ["date=2026-12-26' OR 1=1", "date=2026-12-26&party_size=1 OR 1=1", "date=2026-12-26&party_size=1.5", "date[]=2026-12-26", "party_size[]=2"]) assert.equal((await call('GET', `/availability?${qs}`)).status, 400, qs);
  assert.equal((await call('GET', `/bookings/${encodeURIComponent("SR-1' OR '1'='1")}`, { manage: 'x' })).status, 404);
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: "' OR 1=1 --", password: "' OR '1'='1" } })).status, 401);
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: { $ne: '' }, password: { $ne: '' } } })).status, 422);
});

test('D4 injection: hostile text is stored and returned exactly as typed (parameterised queries)', async () => {
  const staff = await t.login('sana'); const slot = t.makeSlot(50);
  const name = `Robert'); DROP TABLE bookings;--`, note = `<img src=x onerror=alert(1)> ' OR 1=1`;
  const b = await call('POST', '/bookings', { body: t.guest(slot, { guest_name: name, special_requests: note }) });
  assert.equal(b.status, 201); assert.equal(b.json.guest_name, name); assert.equal(b.json.special_requests, note);
  const found = await call('GET', `/staff/bookings?q=${encodeURIComponent("Robert')")}`, { token: staff });
  assert.equal(found.json.meta.total, 1); assert.equal(found.json.data[0].guest_name, name);
  assert.ok(t.count('SELECT COUNT(*) AS n FROM bookings') > 0);                                    // the table is still there
  assert.match(found.headers.get('content-type'), /^application\/json/);                           // never served as HTML
});

test('D5 injection: control characters (including NUL, which cuts strings short in C code) are rejected in text fields', async () => {
  const slot = t.makeSlot(50); const before = t.count('SELECT COUNT(*) AS n FROM bookings');
  for (const [field, value] of [['guest_name', 'Bob\u0000Evil'], ['special_requests', 'a\u0007b'], ['guest_email', 'a\u0000@b.co'], ['guest_phone', '0300\u00001234567']]) {
    const r = await call('POST', '/bookings', { body: t.guest(slot, { [field]: value }) });
    assert.equal(r.status, 422, field); assert.ok(r.json.error.details.some(x => x.field === field), field);
  }
  assert.equal(t.count('SELECT COUNT(*) AS n FROM bookings'), before);
  const ok = await call('POST', '/bookings', { body: t.guest(slot, { special_requests: 'Line one\nLine two\tTabbed' }) });          // ordinary new lines and tabs are fine
  assert.equal(ok.status, 201);
});

// ---------------------------------------------------------------- E. Sessions and password guessing
test('E1 sessions: expired sessions are removed from the database at the next login', async () => {
  t.db.prepare("INSERT INTO staff_sessions (token_hash, staff_id, expires_at) VALUES ('old1', 1, '2020-01-01T00:00:00.000Z'), ('old2', 2, '2020-01-02T00:00:00.000Z')").run();
  await t.login('ayesha');
  assert.equal(t.count("SELECT COUNT(*) AS n FROM staff_sessions WHERE expires_at < '2021-01-01'"), 0);
  assert.ok(t.count('SELECT COUNT(*) AS n FROM staff_sessions') >= 1);                             // live sessions are kept
});

test('E2 password guessing: 5 wrong passwords lock that account for a while, other accounts are unaffected', async () => {
  const wrong = email => call('POST', '/staff/auth/login', { body: { email, password: 'guess' } });
  for (let i = 0; i < 5; i++) assert.equal((await wrong('usman@spiceroute.example')).status, 401, 'attempt ' + (i + 1));
  const locked = await call('POST', '/staff/auth/login', { body: { email: 'usman@spiceroute.example', password: 'ChangeMe123!' } });      // even the right password
  assert.equal(locked.status, 429); assert.equal(locked.json.error.code, 'TOO_MANY_ATTEMPTS'); assert.ok(Number(locked.headers.get('retry-after')) > 0);
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: 'USMAN@SpiceRoute.example', password: 'ChangeMe123!' } })).status, 429);   // case does not matter
  assert.ok(await t.login('sana'));                                                                // another account still signs in
});

test('E3 password guessing: a correct login resets the failure counter', async () => {
  const wrong = () => call('POST', '/staff/auth/login', { body: { email: 'ayesha@spiceroute.example', password: 'guess' } });
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4; i++) assert.equal((await wrong()).status, 401);
    assert.equal((await call('POST', '/staff/auth/login', { body: { email: 'ayesha@spiceroute.example', password: 'ChangeMe123!' } })).status, 200, 'round ' + round);
  }
});

test('E4 passwords are compared exactly as typed (spaces are part of a password)', async () => {
  const { hashPassword } = require('../src/auth');
  t.db.prepare("INSERT INTO staff_users (name, email, password_hash, role) VALUES ('Space Pass', 'space@spiceroute.example', ?, 'host')").run(hashPassword('  two spaces  '));
  const ok = await call('POST', '/staff/auth/login', { body: { email: 'space@spiceroute.example', password: '  two spaces  ' } });
  assert.equal(ok.status, 200);
  assert.equal((await call('POST', '/staff/auth/login', { body: { email: 'space@spiceroute.example', password: 'two spaces' } })).status, 401);
});

// ---------------------------------------------------------------- F. Responses, errors, secrets, client
function rawGet(urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(t.root() + urlPath, { method: 'GET', headers }, res => { res.resume(); res.on('end', () => resolve(res)); });
    req.on('error', reject); req.end();
  });
}

test('F1 headers: API responses are not cacheable and not sniffed, and reveal no framework', async () => {
  const slot = t.makeSlot(10);
  const responses = [await call('POST', '/staff/auth/login', { body: { email: 'sana@spiceroute.example', password: 'ChangeMe123!' } }),
    await call('POST', '/bookings', { body: t.guest(slot) }), await call('GET', `/availability?date=${slot.slot_date}`), await call('GET', '/staff/bookings'), await call('GET', '/nope')];
  for (const r of responses) {
    assert.equal(r.headers.get('cache-control'), 'no-store', r.status + ' cache-control');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
  }
});

test('F2 CORS: no other website is allowed to read the API from a browser', async () => {
  const res = await rawGet('/api/v1/availability?date=2030-01-01', { Origin: 'https://evil.example' });
  assert.equal(res.headers['access-control-allow-origin'], undefined);
  assert.equal(res.headers['access-control-allow-credentials'], undefined);
});

test('F3 errors: an unexpected server error shows no internals to the client, only to the log', async () => {
  const original = t.db.prepare.bind(t.db);
  t.db.prepare = () => { throw new Error('boom: secret table path /var/db/spice'); };
  let r;
  try { r = await call('GET', '/availability?date=' + t.addDays(t.todayKarachi(), 5)); } finally { delete t.db.prepare; }
  assert.equal(typeof t.db.prepare, 'function'); assert.equal(t.db.prepare.bind(t.db).toString(), original.toString());
  assert.equal(r.status, 500); assert.equal(r.json.error.code, 'INTERNAL_ERROR');
  assert.ok(!r.text.includes('boom') && !r.text.includes('/var/db') && !r.text.includes('at '));
  assert.ok(t.logs.some(l => l.request_id === r.json.error.request_id && String(l.stack).includes('boom')));
});

test('F4 size limits: an oversized body is refused with 413', async () => {
  const r = await call('POST', '/bookings', { body: JSON.stringify({ guest_name: 'x'.repeat(11 * 1024) }) });
  assert.equal(r.status, 413); assert.equal(r.json.error.code, 'PAYLOAD_TOO_LARGE');
});

test('F5 logging: passwords, staff tokens and guest tokens never appear in the log', async () => {
  const login = await call('POST', '/staff/auth/login', { body: { email: 'sana@spiceroute.example', password: 'ChangeMe123!' } });
  const slot = t.makeSlot(10); const b = await book(slot);
  await call('GET', `/bookings/${b.reference_code}`, { manage: b.manage_token });
  await call('GET', '/staff/me', { token: login.json.token });
  const everything = JSON.stringify(t.logs);
  for (const secret of ['ChangeMe123!', login.json.token, b.manage_token]) assert.ok(!everything.includes(secret), 'a secret was logged');
  assert.ok(t.logs.length > 0 && t.logs.every(l => l.request_id || l.message));
});

test('F6 client: the web client never writes API text as HTML', () => {
  const dir = path.join(__dirname, '..', 'public', 'js');
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'dangerouslySetInnerHTML'])
      assert.ok(!src.includes(banned), `${f} uses ${banned}`);
  }
  for (const f of ['index.html', 'staff.html']) assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8')), f + ' has an inline script');
});

// ---------------------------------------------------------------- G. Default credentials
test('G1 secrets: the sample-data script refuses to run in production', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-prod-'));
  const env = { ...process.env, DB_FILE: path.join(dir, 'p.db'), NODE_ENV: 'production' };
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'migrate.js')], { env: { ...env, NODE_ENV: 'test' }, stdio: 'ignore' });   // build the empty tables the normal way
  let err; try { execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'seed.js')], { env, stdio: 'pipe' }); } catch (e) { err = e; }
  assert.ok(err, 'seed.js should exit with an error');
  assert.match(String(err.stderr), /refus/i);
  const { DatabaseSync } = require('node:sqlite');
  assert.equal(new DatabaseSync(env.DB_FILE).prepare('SELECT COUNT(*) AS n FROM staff_users').get().n, 0);   // no default accounts were created
});

test('G2 secrets: the migrate script (which recreates the database) refuses to run in production and keeps the file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mig-prod-')), 'keep.db');
  fs.writeFileSync(file, 'precious data');
  let err; try { execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'migrate.js')], { env: { ...process.env, DB_FILE: file, NODE_ENV: 'production' }, stdio: 'pipe' }); } catch (e) { err = e; }
  assert.ok(err, 'migrate.js should exit with an error'); assert.match(String(err.stderr), /refus/i);
  assert.equal(fs.readFileSync(file, 'utf8'), 'precious data');
});
