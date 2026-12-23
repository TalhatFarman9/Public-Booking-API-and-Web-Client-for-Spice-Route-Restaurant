const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const file = process.env.DB_FILE || path.join(__dirname, '..', 'db', 'spice_route.db');
if (!fs.existsSync(file)) { console.error(`Database not found at ${file}. Run: npm run db:reset`); process.exit(1); }
const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys = ON');
// Runs fn inside one transaction; any thrown error rolls everything back.
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
module.exports = { db, tx };
