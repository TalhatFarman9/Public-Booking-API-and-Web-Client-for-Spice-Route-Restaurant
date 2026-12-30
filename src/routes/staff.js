const express = require('express');
const { db } = require('../db');
const { ApiError } = require('../errors');
const { sha256, verifyPassword, DUMMY_HASH, createSession, requireStaff, requireRole } = require('../auth');
const { int, str, raw, phone, email, oneOf, parseBody, queryError, hasControl } = require('../validate');
const { validDate } = require('../time');
const svc = require('../services/bookings');

const STATUSES = ['confirmed', 'seated', 'completed', 'cancelled', 'no_show'];
const staffCreateRules = {
  slot_id: { rule: int(1, 2 ** 31), required: true },
  party_size: { rule: int(1, 20), required: true },
  source: { rule: oneOf(['phone', 'walk_in']), required: true },
  guest_name: { rule: str(2, 80), required: true },
  guest_phone: { rule: phone(), nullable: true },
  guest_email: { rule: email(), nullable: true },
  special_requests: { rule: str(0, 300), nullable: true, emptyToNull: true },
  table_id: { rule: int(1, 2 ** 31), nullable: true },
};
const { source, ...staffEditRules } = staffCreateRules;

function idParam(req) {
  if (!/^\d{1,9}$/.test(req.params.id)) throw new ApiError(400, 'INVALID_ID', 'The id in the URL must be a whole number');
  return Number(req.params.id);
}
function loadBooking(req) {
  const b = svc.getById(idParam(req));
  if (!b) throw new ApiError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
  return b;
}

// Per-account guard against password guessing. The per-IP limiter alone does not stop an attacker who rotates addresses.
const MAX_FAILURES = 5, LOCK_MS = 15 * 60e3;
function loginGuard() {
  const failures = new Map();                                         // email -> { count, resetAt }
  const key = email => email.trim().toLowerCase();
  return {
    retryAfter(email) {                                               // seconds left if the account is locked, else 0
      const f = failures.get(key(email));
      if (!f || f.resetAt <= Date.now()) return 0;
      return f.count >= MAX_FAILURES ? Math.ceil((f.resetAt - Date.now()) / 1000) : 0;
    },
    fail(email) {
      if (failures.size > 5000) for (const [k, v] of failures) if (v.resetAt <= Date.now()) failures.delete(k);
      const k = key(email), f = failures.get(k);
      if (!f || f.resetAt <= Date.now()) failures.set(k, { count: 1, resetAt: Date.now() + LOCK_MS }); else f.count++;
    },
    ok(email) { failures.delete(key(email)); },
  };
}

module.exports = ({ loginLimit }) => {
  const r = express.Router();
  const guard = loginGuard();

  // ---- auth ----
  r.post('/auth/login', loginLimit, (req, res) => {
    const { email: mail, password } = parseBody(req.body, { email: { rule: str(1, 120), required: true }, password: { rule: raw(1, 200), required: true } });
    const wait = guard.retryAfter(mail);
    if (wait) { res.set('Retry-After', String(wait)); throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed sign-ins for this account. Try again in a few minutes.'); }
    const user = db.prepare('SELECT * FROM staff_users WHERE email = ? COLLATE NOCASE').get(mail);
    const good = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);   // always hash-compare: same timing for unknown email
    if (!user || !good || !user.is_active) { guard.fail(mail); throw new ApiError(401, 'INVALID_CREDENTIALS', 'Wrong email or password'); }
    guard.ok(mail);
    const session = createSession(user.id);
    db.prepare("UPDATE staff_users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    res.json({ token: session.token, expires_in: session.expires_in, user: { id: user.id, name: user.name, role: user.role } });
  });

  // Everything below needs a valid staff token.
  r.use(requireStaff);

  r.post('/auth/logout', (req, res) => {
    db.prepare('DELETE FROM staff_sessions WHERE token_hash = ?').run(req.tokenHash);
    res.status(204).end();
  });
  r.get('/me', (req, res) => res.json(req.staff));

  // ---- bookings (any staff role) ----
  r.get('/bookings', (req, res) => {
    const q = req.query, details = [], f = {};
    for (const k of ['date', 'from', 'to']) if (q[k] !== undefined) { if (!validDate(q[k])) details.push({ field: k, issue: 'must be a real date like 2026-12-20' }); else f[k] = q[k]; }
    if (q.status !== undefined) { if (!STATUSES.includes(q.status)) details.push({ field: 'status', issue: `must be one of: ${STATUSES.join(', ')}` }); else f.status = q.status; }
    if (q.source !== undefined) { if (!['online', 'phone', 'walk_in'].includes(q.source)) details.push({ field: 'source', issue: 'must be one of: online, phone, walk_in' }); else f.source = q.source; }
    if (q.slot_id !== undefined) { if (!/^\d{1,9}$/.test(q.slot_id)) details.push({ field: 'slot_id', issue: 'must be a whole number' }); else f.slot_id = Number(q.slot_id); }
    if (q.q !== undefined) { if (typeof q.q !== 'string' || q.q.length < 1 || q.q.length > 60 || hasControl(q.q)) details.push({ field: 'q', issue: 'must be 1-60 characters without control characters' }); else f.q = q.q; }
    f.page = 1; f.per_page = 20;
    if (q.page !== undefined) { if (!/^\d{1,6}$/.test(q.page) || Number(q.page) < 1) details.push({ field: 'page', issue: 'must be 1 or more' }); else f.page = Number(q.page); }
    if (q.per_page !== undefined) { if (!/^\d{1,3}$/.test(q.per_page) || Number(q.per_page) < 1 || Number(q.per_page) > 100) details.push({ field: 'per_page', issue: 'must be between 1 and 100' }); else f.per_page = Number(q.per_page); }
    if (details.length) throw queryError(details);
    const { rows, total } = svc.listForStaff(f);
    res.json({ data: rows.map(svc.staffView), meta: { page: f.page, per_page: f.per_page, total } });
  });

  r.get('/bookings/:id', (req, res) => {
    const b = loadBooking(req);
    const history = db.prepare('SELECT from_status, to_status, changed_by, changed_at FROM booking_status_log WHERE booking_id = ? ORDER BY id').all(b.id);
    res.json({ ...svc.staffView(b), history });
  });

  r.post('/bookings', (req, res) => {
    const input = parseBody(req.body, staffCreateRules);
    if (input.source === 'phone' && !input.guest_phone) throw new ApiError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', [{ field: 'guest_phone', issue: 'is required for phone bookings' }]);
    const { booking } = svc.createBooking(input, { source: input.source, staffId: req.staff.id });
    res.status(201).location(`/api/v1/staff/bookings/${booking.id}`).json(svc.staffView(booking));
  });

  r.patch('/bookings/:id', (req, res) => {
    const b = loadBooking(req);
    const changes = parseBody(req.body, staffEditRules, { partial: true });
    res.json(svc.staffView(svc.updateBooking(b.id, changes, { isStaff: true, staffId: req.staff.id })));
  });

  r.post('/bookings/:id/status', (req, res) => {
    const b = loadBooking(req);
    const body = parseBody(req.body, {
      status: { rule: oneOf(STATUSES), required: true },
      table_id: { rule: int(1, 2 ** 31), nullable: true },
      reason: { rule: str(0, 200), nullable: true, emptyToNull: true },
    });
    res.json(svc.staffView(svc.changeStatus(b.id, body, { isStaff: true, staffId: req.staff.id })));
  });

  // ---- admin only: shows the role check (403 for host/manager) ----
  r.get('/users', requireRole('admin'), (req, res) => {
    const data = db.prepare('SELECT id, name, email, role, is_active, last_login_at, created_at FROM staff_users ORDER BY id').all()
      .map(u => ({ ...u, is_active: !!u.is_active }));
    res.json({ data });
  });

  return r;
};
