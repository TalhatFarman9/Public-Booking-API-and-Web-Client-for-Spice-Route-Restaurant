// GENERATED SAMPLE DATA - every name, phone and email here is invented.
// Deterministic: same output every run (seeded random generator).
// Usage: npm run seed   (run after npm run migrate)
// Safety: this script loads generated sample data with default passwords. Never allow it on a production server.
if (process.env.NODE_ENV === 'production') { console.error('Refusing to run: this script loads generated sample data with default passwords, and NODE_ENV is production.'); process.exit(1); }
const path = require('path'), crypto = require('crypto'), { DatabaseSync } = require('node:sqlite');
const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'db', 'spice_route.db');
const db = new DatabaseSync(dbFile); db.exec('PRAGMA foreign_keys = ON');

let s = 20261215;                                        // mulberry32 PRNG
const rnd = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const hashPw = p => { const salt = crypto.randomBytes(8).toString('hex'); return `scrypt$${salt}$${crypto.scryptSync(p, salt, 32).toString('hex')}`; };
const ymd = d => d.toISOString().slice(0, 10);
const code = () => 'SR-' + Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(rnd() * 32)]).join('');

// --- staff (sample password for all: ChangeMe123!) ---
const staff = [['Ayesha Khan','admin'],['Bilal Ahmed','manager'],['Sana Iqbal','host'],['Usman Tariq','host']];
const insStaff = db.prepare(`INSERT INTO staff_users (name,email,password_hash,role,is_sample) VALUES (?,?,?,?,1)`);
staff.forEach(([n, r]) => insStaff.run(n, n.split(' ')[0].toLowerCase() + '@spiceroute.example', hashPw('ChangeMe123!'), r));

// --- tables: 14 tables, 56 seats ---
const tables = [];
for (let i = 1; i <= 6; i++) tables.push([`T${String(i).padStart(2,'0')}`, 'indoor', 2]);
for (let i = 7; i <= 10; i++) tables.push([`T${String(i).padStart(2,'0')}`, 'indoor', 4]);
for (let i = 11; i <= 12; i++) tables.push([`T${i}`, 'outdoor', 4]);
tables.push(['T13', 'family', 8], ['T14', 'private', 12]);
const insTable = db.prepare(`INSERT INTO dining_tables (label,area,capacity) VALUES (?,?,?)`);
tables.forEach(t => insTable.run(...t));
const seatsTotal = tables.reduce((a, t) => a + t[2], 0);

// --- slots: 5 fixed 90-minute seatings/day, 7 days back to 14 days ahead ---
const seatings = [['12:00','13:30'],['13:30','15:00'],['18:00','19:30'],['19:30','21:00'],['21:00','22:30']];
const insSlot = db.prepare(`INSERT INTO availability_slots (slot_date,start_time,end_time,seats_total,is_closed) VALUES (?,?,?,?,?)`);
const k = new Date(Date.now() + 5 * 3600e3);              // today in Asia/Karachi
const today = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()));
const slotRows = [];
for (let d = -7; d <= 14; d++) {
  const date = new Date(today.getTime() + d * 864e5);
  const closed = date.getUTCDay() === 1 && d % 7 === 0 ? 1 : 0;  // sample: some Mondays closed
  seatings.forEach(([a, b]) => { const r = insSlot.run(ymd(date), a, b, seatsTotal, closed); slotRows.push({ id: Number(r.lastInsertRowid), date: ymd(date), closed }); });
}

// --- bookings ---
const first = ['Ali','Hassan','Fatima','Zainab','Omar','Hira','Imran','Maryam','Kamran','Noor','Saad','Areeba','Farhan','Mehwish','Talha','Rabia','Danish','Iqra','Shahid','Laiba'];
const last = ['Malik','Chaudhry','Siddiqui','Butt','Raza','Qureshi','Hussain','Sheikh','Awan','Mirza'];
const sources = ['online','online','online','phone','walk_in'];
const requests = [null,null,null,null,'Birthday cake please','High chair needed','Window seat if possible','Halal-only kitchen confirmation','Quiet table'];
const insB = db.prepare(`INSERT INTO bookings (reference_code,manage_token_hash,slot_id,table_id,source,status,party_size,guest_name,guest_phone,guest_email,special_requests,created_by,cancelled_at,cancel_reason,is_sample)
  VALUES (@ref,@tok,@slot,@table,@source,@status,@party,@name,@phone,@email,@req,@by,@cancelled_at,@cancel_reason,1)`);
const insLog = db.prepare(`INSERT INTO booking_status_log (booking_id,from_status,to_status,changed_by) VALUES (?,?,?,?)`);
const remaining = new Map(slotRows.map(r => [r.id, seatsTotal]));
const refs = new Set(); let n = 0;
db.exec('BEGIN');
try {
  for (const slot of slotRows.filter(r => !r.closed)) {
    const past = slot.date < ymd(today);
    const count = Math.floor(rnd() * 5);                  // 0-4 bookings per slot
    for (let i = 0; i < count; i++) {
      const party = pick([2,2,2,3,4,4,5,6,8]);
      if (remaining.get(slot.id) < party) continue;
      let ref; do ref = code(); while (refs.has(ref)); refs.add(ref);
      const source = pick(sources), nm = `${pick(first)} ${pick(last)}`;
      let status = 'confirmed'; const roll = rnd();
      if (roll < 0.10) status = 'cancelled'; else if (past) status = roll < 0.16 ? 'no_show' : 'completed';
      const active = !['cancelled','no_show'].includes(status);
      if (active) remaining.set(slot.id, remaining.get(slot.id) - party);
      const b = { ref, tok: crypto.createHash('sha256').update(crypto.randomBytes(16)).digest('hex'), slot: slot.id,
        table: status === 'completed' ? pick(tables.map((t, i) => [t[2], i + 1]).filter(([c]) => c >= party)) [1] : null, source, status, party, name: nm,
        phone: '+92300000' + String(Math.floor(rnd() * 10000)).padStart(4,'0'),
        email: source === 'online' ? nm.toLowerCase().replace(' ', '.') + '@example.test' : null,
        req: pick(requests), by: source === 'online' ? null : 3,
        cancelled_at: status === 'cancelled' ? new Date().toISOString() : null,
        cancel_reason: status === 'cancelled' ? 'Plans changed (sample)' : null };
      const id = Number(insB.run(b).lastInsertRowid); n++;
      insLog.run(id, null, 'confirmed', b.by);
      if (status !== 'confirmed') insLog.run(id, 'confirmed', status, status === 'cancelled' ? null : 3);
    }
  }
  const upd = db.prepare(`UPDATE availability_slots SET seats_booked = ? WHERE id = ?`);
  for (const [id, rem] of remaining) upd.run(seatsTotal - rem, id);
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); throw e; }
console.log('*** GENERATED SAMPLE DATA - not real guests ***');
console.log(`staff: ${staff.length}, tables: ${tables.length} (${seatsTotal} seats), slots: ${slotRows.length}, bookings: ${n}`);
console.log('sample staff login: ayesha@spiceroute.example / ChangeMe123!');
