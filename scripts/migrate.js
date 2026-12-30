// Applies every .sql file in db/migrations in order. Usage: npm run migrate
// Safety: this script recreates (deletes) the database. Never allow it on a production server.
if (process.env.NODE_ENV === 'production') { console.error('Refusing to run: this script recreates (deletes) the database, and NODE_ENV is production.'); process.exit(1); }
const fs = require('fs'), path = require('path'), { DatabaseSync } = require('node:sqlite');
const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'db', 'spice_route.db');
const dir = path.join(__dirname, '..', 'db', 'migrations');
if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);          // dev only: always start clean
const db = new DatabaseSync(dbFile);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
  db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  console.log('applied', f);
}
console.log('database ready:', dbFile);
