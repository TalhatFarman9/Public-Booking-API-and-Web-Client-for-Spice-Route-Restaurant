-- Login sessions for staff. The raw token is shown to the staff member once;
-- only its SHA-256 hash is stored, so a leaked database cannot be used to log in.
CREATE TABLE staff_sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash  TEXT    NOT NULL UNIQUE,
  staff_id    INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  expires_at  TEXT    NOT NULL,                         -- ISO time, UTC
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_staff ON staff_sessions (staff_id);
