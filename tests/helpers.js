// Shared test setup: a fresh temporary database (migrated + seeded with generated sample data),
// the real Express app on a random port, and small helpers for calling it.
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');

function start({ limits, extraLimits } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spice-'));
  process.env.DB_FILE = path.join(dir, 'test.db');
  for (const s of ['migrate.js', 'seed.js'])
    execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', s)], { env: { ...process.env, NODE_ENV: 'test' }, stdio: 'ignore' });

  const { createApp } = require('../src/app');
  const { db } = require('../src/db');
  const { todayKarachi, addDays } = require('../src/time');

  const logs = [];
  const roomy = { general: { windowMs: 1e3, max: 1e6 }, createBooking: { windowMs: 1e3, max: 1e6 }, login: { windowMs: 1e3, max: 1e6 } };
  const server = createApp({ limits: limits || roomy, logger: { info: l => logs.push(l), warn: l => logs.push(l), error: l => logs.push(l) } }).listen(0);
  const ready = new Promise(r => server.on('listening', r));
  const root = () => `http://127.0.0.1:${server.address().port}`;

  async function call(method, url, { body, headers = {}, token, manage } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = `Bearer ${token}`;
    if (manage) h['X-Manage-Token'] = manage;
    const res = await fetch(root() + '/api/v1' + url, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, json, text };
  }
  const login = async (who = 'sana', password = 'ChangeMe123!') =>
    (await call('POST', '/staff/auth/login', { body: { email: `${who}@spiceroute.example`, password } })).json.token;

  let phoneN = 5000;
  const newPhone = () => `0300000${++phoneN}`;
  let timeN = 0;
  // A private seating with exactly `seats` seats on a day far enough ahead that the 2-hour cutoff never applies.
  function makeSlot(seats, daysAhead = 20) {
    const date = addDays(todayKarachi(), daysAhead), start = `${String(8 + Math.floor(timeN / 4)).padStart(2, '0')}:${['00', '15', '30', '45'][timeN % 4]}`;
    timeN++;
    db.prepare('INSERT INTO availability_slots (slot_date, start_time, end_time, seats_total) VALUES (?,?,?,?)').run(date, start, '23:59', seats);
    return db.prepare('SELECT * FROM availability_slots WHERE slot_date = ? AND start_time = ?').get(date, start);
  }
  const guest = (slot, extra = {}) => ({ slot_id: slot.id, party_size: 2, guest_name: 'Test Guest', guest_phone: newPhone(), ...extra });
  const seatsBooked = id => db.prepare('SELECT seats_booked FROM availability_slots WHERE id = ?').get(id).seats_booked;
  const count = sql => db.prepare(sql).get().n;

  return { ready, server, root, call, login, newPhone, makeSlot, guest, seatsBooked, count, db, logs, close: () => server.close(), todayKarachi, addDays };
}
module.exports = { start };
