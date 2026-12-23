// Checks the generated sample data is consistent. Usage: npm run verify
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, '..', 'db', 'spice_route.db'));

const one = sql => db.prepare(sql).get();
const checks = [
  ['seats_booked matches active bookings in every slot',
   `SELECT COUNT(*) AS bad FROM availability_slots s WHERE s.seats_booked !=
    (SELECT COALESCE(SUM(party_size),0) FROM bookings b WHERE b.slot_id = s.id AND b.status IN ('confirmed','seated','completed'))`],
  ['no slot is overbooked',
   `SELECT COUNT(*) AS bad FROM availability_slots WHERE seats_booked > seats_total`],
  ['no booking has a table smaller than its party',
   `SELECT COUNT(*) AS bad FROM bookings b JOIN dining_tables t ON t.id = b.table_id WHERE b.party_size > t.capacity`],
  ['all rows are marked as sample data',
   `SELECT COUNT(*) AS bad FROM bookings WHERE is_sample = 0`],
];

let failed = 0;
for (const [name, sql] of checks) {
  const bad = one(sql).bad;
  console.log(bad === 0 ? 'PASS' : 'FAIL', '-', name);
  if (bad) failed++;
}
const n = one('SELECT COUNT(*) AS n FROM bookings').n;
console.log(`${n} bookings checked (generated sample data)`);
process.exit(failed ? 1 : 0);
