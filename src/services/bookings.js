// All booking rules live here, so routes stay thin and every change to seats is transactional.
const crypto = require('crypto');
const { db, tx } = require('../db');
const { ApiError } = require('../errors');
const { at, isoFromDb } = require('../time');
const { sha256 } = require('../auth');

const ACTIVE = "('confirmed','seated')";
const CUTOFF_MS = 2 * 3600e3;                         // guests cannot book/change/cancel within 2 hours of the seating
const FINAL = ['completed', 'cancelled', 'no_show'];
const TRANSITIONS = { confirmed: ['seated', 'cancelled', 'no_show'], seated: ['completed'], completed: [], cancelled: [], no_show: [] };

const SELECT = `SELECT b.*, s.slot_date, s.start_time, s.end_time, t.label AS table_label
  FROM bookings b JOIN availability_slots s ON s.id = b.slot_id LEFT JOIN dining_tables t ON t.id = b.table_id`;
const getByRef = ref => db.prepare(`${SELECT} WHERE b.reference_code = ?`).get(ref);
const getById = id => db.prepare(`${SELECT} WHERE b.id = ?`).get(id);

function publicView(b) {
  return { reference_code: b.reference_code, status: b.status,
    slot: { slot_id: b.slot_id, date: b.slot_date, start_time: b.start_time, end_time: b.end_time },
    party_size: b.party_size, guest_name: b.guest_name, guest_phone: b.guest_phone || null,
    special_requests: b.special_requests, created_at: isoFromDb(b.created_at) };
}
function staffView(b) {
  return { id: b.id, reference_code: b.reference_code, slot_id: b.slot_id, date: b.slot_date, start_time: b.start_time, end_time: b.end_time,
    table: b.table_id ? { id: b.table_id, label: b.table_label } : null, source: b.source, status: b.status, party_size: b.party_size,
    guest_name: b.guest_name, guest_phone: b.guest_phone || null, guest_email: b.guest_email, special_requests: b.special_requests,
    cancel_reason: b.cancel_reason, created_by: b.created_by, created_at: isoFromDb(b.created_at), updated_at: isoFromDb(b.updated_at) };
}

function assertSlotBookable(slot, isStaff) {
  if (slot.is_closed) throw new ApiError(409, 'SLOT_CLOSED', 'This seating is closed');
  if (isStaff) { if (at(slot.slot_date, slot.end_time) <= new Date()) throw new ApiError(409, 'SLOT_IN_PAST', 'This seating has already ended'); }
  else if (at(slot.slot_date, slot.start_time) - Date.now() < CUTOFF_MS)
    throw new ApiError(409, 'BOOKING_CUTOFF_PASSED', 'Online bookings close 2 hours before the seating. Please phone the restaurant.');
}
function assertGuestCutoff(b) {
  if (at(b.slot_date, b.start_time) - Date.now() < CUTOFF_MS)
    throw new ApiError(409, 'BOOKING_CUTOFF_PASSED', 'Changes close 2 hours before the seating. Please phone the restaurant.');
}
function reserveSeats(slotId, n) {
  const r = db.prepare('UPDATE availability_slots SET seats_booked = seats_booked + ? WHERE id = ? AND seats_booked + ? <= seats_total').run(n, slotId, n);
  if (r.changes === 0) throw new ApiError(409, 'SLOT_FULL', 'Not enough seats left in this seating');
}
const releaseSeats = (slotId, n) => db.prepare('UPDATE availability_slots SET seats_booked = MAX(0, seats_booked - ?) WHERE id = ?').run(n, slotId);
function assertNoDuplicate(slotId, phone, exceptId) {
  if (!phone) return;
  const d = db.prepare(`SELECT 1 FROM bookings WHERE slot_id = ? AND guest_phone = ? AND status IN ${ACTIVE} AND id != ?`).get(slotId, phone, exceptId || 0);
  if (d) throw new ApiError(409, 'DUPLICATE_BOOKING', 'This phone number already has an active booking in this seating');
}
function assertTable(tableId, party, slotId, exceptId) {
  const t = db.prepare('SELECT * FROM dining_tables WHERE id = ? AND is_active = 1').get(tableId);
  if (!t) throw new ApiError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', [{ field: 'table_id', issue: 'table does not exist or is not active' }]);
  if (t.capacity < party) throw new ApiError(409, 'TABLE_TOO_SMALL', `Table ${t.label} seats ${t.capacity}, party is ${party}`);
  const taken = db.prepare(`SELECT 1 FROM bookings WHERE slot_id = ? AND table_id = ? AND status IN ${ACTIVE} AND id != ?`).get(slotId, tableId, exceptId || 0);
  if (taken) throw new ApiError(409, 'TABLE_TAKEN', `Table ${t.label} already has a booking in this seating`);
}
const logStatus = (bookingId, from, to, staffId) =>
  db.prepare('INSERT INTO booking_status_log (booking_id, from_status, to_status, changed_by) VALUES (?,?,?,?)').run(bookingId, from, to, staffId || null);

function newReference() {
  for (;;) {
    const ref = 'SR-' + Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
    if (!db.prepare('SELECT 1 FROM bookings WHERE reference_code = ?').get(ref)) return ref;
  }
}

function createBooking(input, { source, staffId = null }) {
  const isStaff = source !== 'online';
  return tx(() => {
    const slot = db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(input.slot_id);
    if (!slot) throw new ApiError(404, 'SLOT_NOT_FOUND', 'Seating not found');
    assertSlotBookable(slot, isStaff);
    assertNoDuplicate(slot.id, input.guest_phone);
    reserveSeats(slot.id, input.party_size);                         // atomic: fails with SLOT_FULL instead of overbooking
    if (input.table_id) assertTable(input.table_id, input.party_size, slot.id);
    const secret = crypto.randomBytes(16).toString('hex');            // shown once to online guests; only the hash is stored
    const ref = newReference();
    const r = db.prepare(`INSERT INTO bookings (reference_code, manage_token_hash, slot_id, table_id, source, status, party_size,
      guest_name, guest_phone, guest_email, special_requests, created_by) VALUES (?,?,?,?,?,'confirmed',?,?,?,?,?,?)`)
      .run(ref, sha256(secret), slot.id, input.table_id || null, source, input.party_size, input.guest_name,
        input.guest_phone || '', input.guest_email || null, input.special_requests || null, staffId);
    logStatus(Number(r.lastInsertRowid), null, 'confirmed', staffId);
    return { booking: getById(Number(r.lastInsertRowid)), manageToken: isStaff ? null : secret };
  });
}

function updateBooking(id, changes, { isStaff, staffId = null }) {
  return tx(() => {
    const b = getById(id);
    const editable = isStaff ? ['confirmed', 'seated'] : ['confirmed'];
    if (!editable.includes(b.status)) throw new ApiError(409, 'BOOKING_NOT_EDITABLE', `A ${b.status} booking cannot be edited`);
    if (!isStaff) assertGuestCutoff(b);
    const slotId = changes.slot_id ?? b.slot_id, party = changes.party_size ?? b.party_size;
    const slotChanged = slotId !== b.slot_id, seatsChanged = slotChanged || party !== b.party_size;
    if (seatsChanged) {
      const slot = db.prepare('SELECT * FROM availability_slots WHERE id = ?').get(slotId);
      if (!slot) throw new ApiError(404, 'SLOT_NOT_FOUND', 'Seating not found');
      assertSlotBookable(slot, isStaff);
      releaseSeats(b.slot_id, b.party_size);
      reserveSeats(slotId, party);                                   // if this throws, the release above is rolled back too
    }
    const phone = changes.guest_phone ?? b.guest_phone;
    if (slotChanged || (changes.guest_phone && changes.guest_phone !== b.guest_phone)) assertNoDuplicate(slotId, phone, b.id);
    const set = { ...changes };
    if (changes.guest_phone === null) {                              // the column is NOT NULL: only walk-ins may have no phone
      if (b.source !== 'walk_in') throw new ApiError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', [{ field: 'guest_phone', issue: 'cannot be removed from phone and online bookings' }]);
      set.guest_phone = '';
    }
    if (slotChanged && changes.table_id === undefined) set.table_id = null;           // old table belongs to the old seating
    const tableId = set.table_id !== undefined ? set.table_id : b.table_id;
    if (tableId && (set.table_id !== undefined || seatsChanged)) assertTable(tableId, party, slotId, b.id);
    const cols = Object.keys(set);
    if (cols.length) {
      db.prepare(`UPDATE bookings SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...cols.map(c => set[c]), b.id);
    }
    return getById(b.id);
  });
}

// Moves a booking through its life cycle. Used by staff for every transition and by guests (via cancelByGuest) for cancel.
function changeStatus(id, { status, table_id, reason }, { isStaff, staffId = null }) {
  return tx(() => {
    const b = getById(id);
    if (!TRANSITIONS[b.status].includes(status))
      throw new ApiError(409, status === 'cancelled' && !isStaff ? 'BOOKING_NOT_CANCELLABLE' : 'INVALID_TRANSITION',
        status === 'cancelled' && !isStaff ? `This booking cannot be cancelled because it is ${b.status}` : `A ${b.status} booking cannot become ${status}`);
    if (!isStaff) assertGuestCutoff(b);
    if (status === 'seated') {
      const t = table_id ?? b.table_id;
      if (!t) throw new ApiError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', [{ field: 'table_id', issue: 'is required to seat a booking' }]);
      assertTable(t, b.party_size, b.slot_id, b.id);
      db.prepare('UPDATE bookings SET table_id = ? WHERE id = ?').run(t, b.id);
    }
    if (status === 'cancelled' || status === 'no_show') releaseSeats(b.slot_id, b.party_size);
    db.prepare(`UPDATE bookings SET status = ?, cancelled_at = CASE WHEN ? = 'cancelled' THEN datetime('now') ELSE cancelled_at END,
      cancel_reason = CASE WHEN ? = 'cancelled' THEN ? ELSE cancel_reason END, updated_at = datetime('now') WHERE id = ?`)
      .run(status, status, status, reason || null, b.id);
    logStatus(b.id, b.status, status, staffId);
    return getById(b.id);
  });
}

function listForStaff(f) {
  const where = [], params = [];
  const add = (sql, v) => { where.push(sql); params.push(v); };
  if (f.date) add('s.slot_date = ?', f.date);
  if (f.from) add('s.slot_date >= ?', f.from);
  if (f.to) add('s.slot_date <= ?', f.to);
  if (f.slot_id) add('b.slot_id = ?', f.slot_id);
  if (f.status) add('b.status = ?', f.status);
  if (f.source) add('b.source = ?', f.source);
  if (f.q) {
    // The search text is data: % and _ typed by staff are matched literally (escaped with \), so "%" cannot list every booking.
    const like = '%' + f.q.replace(/[\\%_]/g, '\\$&') + '%';
    where.push("(b.guest_name LIKE ? ESCAPE '\\' OR b.guest_phone LIKE ? ESCAPE '\\' OR b.reference_code LIKE ? ESCAPE '\\')"); params.push(like, like, like);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM bookings b JOIN availability_slots s ON s.id = b.slot_id ${w}`).get(...params).n;
  const rows = db.prepare(`${SELECT} ${w} ORDER BY s.slot_date, s.start_time, b.id LIMIT ? OFFSET ?`).all(...params, f.per_page, (f.page - 1) * f.per_page);
  return { rows, total };
}

module.exports = { getByRef, getById, publicView, staffView, createBooking, updateBooking, changeStatus, listForStaff, CUTOFF_MS };
