const crypto = require('crypto');
const { db } = require('./db');
const { ApiError } = require('./errors');

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEqualHex = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Stored format: scrypt$<salt>$<hash> (same as scripts/seed.js)
function hashPassword(pw) {
  const salt = crypto.randomBytes(8).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  return safeEqualHex(crypto.scryptSync(pw, salt, 32).toString('hex'), hash);
}
const DUMMY_HASH = hashPassword('not-a-real-password');   // used so unknown emails take the same time as wrong passwords

const SESSION_HOURS = 8;
function createSession(staffId) {
  db.prepare('DELETE FROM staff_sessions WHERE expires_at <= ?').run(new Date().toISOString());   // expired sessions are useless: do not let them pile up
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600e3).toISOString();
  db.prepare('INSERT INTO staff_sessions (token_hash, staff_id, expires_at) VALUES (?,?,?)').run(sha256(token), staffId, expires);
  return { token, expires_in: SESSION_HOURS * 3600 };
}

function bearer(req) {
  const m = /^Bearer ([A-Za-z0-9]+)$/.exec(req.get('Authorization') || '');
  return m ? m[1] : null;
}

// Authentication: who are you? Rejects with 401 when there is no valid, unexpired token.
function requireStaff(req, res, next) {
  const token = bearer(req);
  const fail = () => { res.set('WWW-Authenticate', 'Bearer'); return next(new ApiError(401, 'UNAUTHORIZED', 'A valid staff token is required')); };
  if (!token) return fail();
  const row = db.prepare(`SELECT st.id, st.name, st.email, st.role, ss.token_hash, ss.expires_at
    FROM staff_sessions ss JOIN staff_users st ON st.id = ss.staff_id
    WHERE ss.token_hash = ? AND st.is_active = 1`).get(sha256(token));
  if (!row || new Date(row.expires_at) <= new Date()) return fail();
  req.staff = { id: row.id, name: row.name, email: row.email, role: row.role };
  req.tokenHash = row.token_hash;
  next();
}
// Authorisation: are you allowed? Rejects with 403 when the role is not in the list.
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.staff.role) ? next() : next(new ApiError(403, 'FORBIDDEN', `This action needs one of these roles: ${roles.join(', ')}`));

module.exports = { sha256, safeEqualHex, hashPassword, verifyPassword, DUMMY_HASH, createSession, requireStaff, requireRole };
