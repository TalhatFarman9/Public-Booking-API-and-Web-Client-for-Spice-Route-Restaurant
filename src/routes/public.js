const express = require('express');
const { db } = require('../db');
const { ApiError } = require('../errors');
const { sha256, safeEqualHex } = require('../auth');
const { int, str, phone, email, parseBody, queryError } = require('../validate');
const { todayKarachi, addDays, at, validDate } = require('../time');
const svc = require('../services/bookings');

const createRules = {
  slot_id: { rule: int(1, 2 ** 31), required: true },
  party_size: { rule: int(1, 12), required: true },
  guest_name: { rule: str(2, 80), required: true },
  guest_phone: { rule: phone(), required: true },
  guest_email: { rule: email(), nullable: true },
  special_requests: { rule: str(0, 300), nullable: true, emptyToNull: true },
};
const editRules = {
  slot_id: createRules.slot_id, party_size: createRules.party_size,
  guest_email: createRules.guest_email, special_requests: createRules.special_requests,
};

// Guests prove ownership with the secret returned when the booking was created.
function loadOwnBooking(req) {
  const token = req.get('X-Manage-Token');
  if (!token) throw new ApiError(401, 'MANAGE_TOKEN_REQUIRED', 'Send your booking token in the X-Manage-Token header');
  const b = svc.getByRef(req.params.ref.toUpperCase());
  // Wrong token and unknown reference give the same 404, so references cannot be guessed.
  if (!b || !safeEqualHex(sha256(token), b.manage_token_hash)) throw new ApiError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
  return b;
}

module.exports = ({ general, createBookingLimit }) => {
  const r = express.Router();
  r.use(general);

  r.get('/availability', (req, res) => {
    const { date, party_size } = req.query, details = [];
    if (typeof date !== 'string' || !validDate(date)) details.push({ field: 'date', issue: 'is required and must be a real date like 2026-12-20' });
    let party = null;
    if (party_size !== undefined) {
      if (typeof party_size !== 'string' || !/^\d{1,3}$/.test(party_size)) details.push({ field: 'party_size', issue: 'must be a whole number' });
      else party = Number(party_size);
    }
    if (details.length) throw queryError(details);
    const problems = [];
    if (date < todayKarachi()) problems.push({ field: 'date', issue: 'must not be in the past' });
    if (date > addDays(todayKarachi(), 60)) problems.push({ field: 'date', issue: 'must be within the next 60 days' });
    if (party !== null && (party < 1 || party > 12)) problems.push({ field: 'party_size', issue: 'must be between 1 and 12' });
    if (problems.length) throw new ApiError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', problems);

    const rows = db.prepare('SELECT * FROM availability_slots WHERE slot_date = ? AND is_closed = 0 ORDER BY start_time').all(date);
    const now = Date.now();
    const slots = rows
      .filter(s => at(s.slot_date, s.start_time) > now)                              // already started: hidden
      .map(s => ({ slot_id: s.id, start_time: s.start_time, end_time: s.end_time, seats_left: s.seats_total - s.seats_booked,
        available: s.seats_total - s.seats_booked > 0 && at(s.slot_date, s.start_time) - now >= svc.CUTOFF_MS }))
      .filter(s => party === null || s.seats_left >= party);
    res.json({ date, slots });
  });

  r.post('/bookings', createBookingLimit, (req, res) => {
    const input = parseBody(req.body, createRules);
    const { booking, manageToken } = svc.createBooking(input, { source: 'online' });
    res.status(201).location(`/api/v1/bookings/${booking.reference_code}`).json({ ...svc.publicView(booking), manage_token: manageToken });
  });

  r.get('/bookings/:ref', (req, res) => res.json(svc.publicView(loadOwnBooking(req))));

  r.patch('/bookings/:ref', (req, res) => {
    const b = loadOwnBooking(req);
    const changes = parseBody(req.body, editRules, { partial: true });
    res.json(svc.publicView(svc.updateBooking(b.id, changes, { isStaff: false })));
  });

  r.post('/bookings/:ref/cancel', (req, res) => {
    const b = loadOwnBooking(req);
    const { reason } = parseBody(req.body, { reason: { rule: str(0, 200), nullable: true, emptyToNull: true } });
    const done = svc.changeStatus(b.id, { status: 'cancelled', reason }, { isStaff: false });
    res.json({ reference_code: done.reference_code, status: done.status, cancelled_at: new Date(Date.parse(done.updated_at)).toISOString() });
  });

  return r;
};
