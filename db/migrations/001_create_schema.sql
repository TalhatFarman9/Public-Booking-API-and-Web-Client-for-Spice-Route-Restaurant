-- Spice Route Restaurant - booking service schema (SQLite)
-- Run with: npm run migrate
PRAGMA foreign_keys = ON;

-- 1. Staff who log in to the staff dashboard -----------------------------
CREATE TABLE staff_users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL,
  email          TEXT    NOT NULL UNIQUE,
  password_hash  TEXT    NOT NULL,                      -- scrypt, never plain text
  role           TEXT    NOT NULL CHECK (role IN ('admin','manager','host')),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  is_sample      INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)), -- 1 = generated sample data
  last_login_at  TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- 2. Physical tables in the restaurant ----------------------------------
CREATE TABLE dining_tables (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  label       TEXT    NOT NULL UNIQUE,                  -- e.g. "T07"
  area        TEXT    NOT NULL CHECK (area IN ('indoor','outdoor','family','private')),
  capacity    INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 20),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

-- 3. Availability: one row = one seating on one date --------------------
CREATE TABLE availability_slots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  slot_date     TEXT    NOT NULL,                       -- YYYY-MM-DD (restaurant local time, Asia/Karachi)
  start_time    TEXT    NOT NULL,                       -- HH:MM
  end_time      TEXT    NOT NULL,                       -- HH:MM
  seats_total   INTEGER NOT NULL CHECK (seats_total >= 0),
  seats_booked  INTEGER NOT NULL DEFAULT 0 CHECK (seats_booked >= 0),
  is_closed     INTEGER NOT NULL DEFAULT 0 CHECK (is_closed IN (0,1)),
  UNIQUE (slot_date, start_time),
  CHECK (seats_booked <= seats_total),                  -- DB refuses overbooking
  CHECK (end_time > start_time)
);
CREATE INDEX idx_slots_date ON availability_slots (slot_date);

-- 4. Bookings: online, phone and walk-in all live here -------------------
CREATE TABLE bookings (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_code   TEXT    NOT NULL UNIQUE,             -- guest-facing, e.g. SR-7K3Q9X
  manage_token_hash TEXT   NOT NULL,                    -- SHA-256 of a secret returned once at creation; guest uses the secret to view/cancel
  slot_id          INTEGER NOT NULL REFERENCES availability_slots(id),
  table_id         INTEGER REFERENCES dining_tables(id),-- assigned by staff, nullable until then
  source           TEXT    NOT NULL CHECK (source IN ('online','phone','walk_in')),
  status           TEXT    NOT NULL DEFAULT 'confirmed'
                   CHECK (status IN ('confirmed','seated','completed','cancelled','no_show')),
  party_size       INTEGER NOT NULL CHECK (party_size BETWEEN 1 AND 20),
  guest_name       TEXT    NOT NULL,
  guest_phone      TEXT    NOT NULL,                    -- normalised +923XXXXXXXXX
  guest_email      TEXT,
  special_requests TEXT,
  created_by       INTEGER REFERENCES staff_users(id),  -- NULL for online bookings
  cancelled_at     TEXT,
  cancel_reason    TEXT,
  is_sample        INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_bookings_slot   ON bookings (slot_id, status);
CREATE INDEX idx_bookings_phone  ON bookings (guest_phone);
CREATE INDEX idx_bookings_status ON bookings (status);

-- Audit trail of status changes (who did what, when) ---------------------
CREATE TABLE booking_status_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id  INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  changed_by  INTEGER REFERENCES staff_users(id),       -- NULL = guest
  changed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
