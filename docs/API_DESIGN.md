# Spice Route Restaurant - Booking API Design

> **Implementation status (Task 2):** availability, guest bookings (create / view / edit / cancel), staff login/logout/me, staff bookings (list / get / create / edit / status) and `GET /staff/users` are built. Slot, table and staff-user management (sections 4.3 to 4.5, except `GET /staff/users`) are designed but not built yet. The README lists exactly what runs.

Version 1 - base URL `/api/v1` - JSON only (`Content-Type: application/json`).
Schema: [`db/migrations/001_create_schema.sql`](../db/migrations/001_create_schema.sql) - ERD: [`ERD.md`](ERD.md)

## 1. Conventions

| Topic | Rule |
|---|---|
| Dates / times | Restaurant local time (Asia/Karachi). Dates `YYYY-MM-DD`, times `HH:MM` 24-hour. |
| Phone numbers | Accepted as `03XXXXXXXXX` or `+923XXXXXXXXX`; always stored and returned as `+923XXXXXXXXX`. |
| Guest auth | None to browse or create. To view/change/cancel a booking the guest sends header `X-Manage-Token` (returned once when the booking is created). |
| Staff auth | `POST /staff/auth/login` returns a token; send `Authorization: Bearer <token>`. Roles: `host` < `manager` < `admin`. |
| Pagination | `?page=1&per_page=20` (max 100). Lists return `{ "data": [...], "meta": { "page", "per_page", "total" } }`. |
| Rate limit | Public endpoints: 60 requests/min per IP. `POST /bookings`: 10/hour per IP. Exceeded -> `429`. |

### Error shape (every error, every endpoint)

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Human readable summary",
             "details": [ { "field": "party_size", "issue": "must be between 1 and 12" } ] } }
```
`details` is present for `422` (field errors) and for `400 INVALID_QUERY`. `request_id` is the same value as the `X-Request-Id` response header and appears in the server log line for that request.

### Common status codes

| Code | Meaning |
|---|---|
| 200 | OK (read / update / action done) |
| 201 | Created |
| 204 | Deleted, no body |
| 400 | Malformed JSON or bad query parameter |
| 401 | Missing/invalid staff token or manage token |
| 403 | Authenticated but role not allowed |
| 404 | Resource not found |
| 409 | Conflict (slot full, duplicate booking, invalid status transition) |
| 422 | Validation failed (body is well-formed but values are wrong) |
| 429 | Rate limit exceeded |

## 2. Resources at a glance

| Resource | Guest (public) | Staff |
|---|---|---|
| Availability | `GET /availability` | - |
| Bookings | `POST /bookings`, `GET/PATCH /bookings/{ref}`, `POST /bookings/{ref}/cancel` | `GET/POST /staff/bookings`, `GET/PATCH /staff/bookings/{id}`, `POST /staff/bookings/{id}/status` |
| Slots | - | `GET/POST /staff/slots`, `PATCH /staff/slots/{id}` |
| Tables | - | `GET/POST /staff/tables`, `PATCH /staff/tables/{id}` |
| Auth | - | `POST /staff/auth/login`, `POST /staff/auth/logout`, `GET /staff/me` |
| Staff users | - | `GET/POST /staff/users`, `PATCH /staff/users/{id}` (admin only) |

Business constants: party size **1-12** (bigger groups must phone), online bookings close **2 hours before** the seating starts, a guest may hold **at most 1 active booking per slot** (same phone).

---

## 3. Public (guest) endpoints

### 3.1 `GET /availability`
List open seatings for one date.

Query: `date` (required, `YYYY-MM-DD`, today..today+60 days), `party_size` (optional, 1-12; if given only slots that can fit it are returned).

`200 OK`
```json
{ "date": "2026-12-20",
  "slots": [
    { "slot_id": 41, "start_time": "19:30", "end_time": "21:00", "seats_left": 22, "available": true },
    { "slot_id": 42, "start_time": "21:00", "end_time": "22:30", "seats_left": 0,  "available": false }
  ] }
```
Errors: `400` missing/invalid `date`; `422` date in the past or > 60 days ahead, `party_size` out of range.
Notes: closed slots and past slots are not listed. Only `seats_left` is exposed, never guest data.

### 3.2 `POST /bookings`
Create an online booking.

Request
```json
{ "slot_id": 41, "party_size": 4, "guest_name": "Hassan Hussain",
  "guest_phone": "0300 0000808", "guest_email": "hassan@example.test",
  "special_requests": "Birthday cake please" }
```
Validation

| Field | Rule |
|---|---|
| `slot_id` | required, integer, must exist, not closed |
| `party_size` | required, integer 1-12, must be <= seats left in the slot |
| `guest_name` | required, 2-80 chars |
| `guest_phone` | required, matches `^(\+92\|0)3\d{9}$` after removing spaces and dashes |
| `guest_email` | optional, valid email, max 120 |
| `special_requests` | optional, max 300 chars |
| (rule) | slot must start more than 2 hours from now |
| (rule) | same phone cannot already have an active booking in this slot |

`201 Created` (header `Location: /api/v1/bookings/SR-7K3Q9X`)
```json
{ "reference_code": "SR-7K3Q9X", "manage_token": "e5c1...32 hex chars...",
  "status": "confirmed", "slot": { "slot_id": 41, "date": "2026-12-20", "start_time": "19:30", "end_time": "21:00" },
  "party_size": 4, "guest_name": "Hassan Hussain", "guest_phone": "+923000000808",
  "special_requests": "Birthday cake please", "created_at": "2026-12-15T10:15:00+05:00" }
```
`manage_token` is shown **only in this response** (the DB keeps a hash). The guest must keep it.
Errors: `422` validation; `404` slot not found; `409` `SLOT_FULL` (not enough seats), `SLOT_CLOSED`, `DUPLICATE_BOOKING`, `BOOKING_CUTOFF_PASSED`; `429`.

### 3.3 `GET /bookings/{reference_code}`
Header: `X-Manage-Token: <token>`

`200 OK` - same shape as 3.2 without `manage_token`, plus `"status"` (`confirmed | seated | completed | cancelled | no_show`).
Errors: `401` missing/wrong token; `404` unknown reference. (A wrong token on a real reference also returns `404` so references cannot be guessed.)

### 3.4 `PATCH /bookings/{reference_code}`
Header: `X-Manage-Token`. Change details of a **confirmed** booking. All fields optional, at least one required.

Request: `{ "slot_id": 43, "party_size": 5, "special_requests": "Window seat" }`
Validation: same field rules as 3.2; a new `slot_id` or larger `party_size` must have seats and respect the 2-hour cutoff measured from the **current** slot.
`200 OK` updated booking. Errors: `401`, `404`, `409` (`SLOT_FULL`, `BOOKING_NOT_EDITABLE` when status is not `confirmed`, `BOOKING_CUTOFF_PASSED`), `422`.
Name and phone cannot be changed online (call the restaurant) - sending them gives `422`.

### 3.5 `POST /bookings/{reference_code}/cancel`
Header: `X-Manage-Token`. Request body optional: `{ "reason": "Plans changed" }` (max 200 chars).

`200 OK` `{ "reference_code": "SR-7K3Q9X", "status": "cancelled", "cancelled_at": "2026-12-16T09:00:00+05:00" }`
Frees the seats in the slot. Errors: `401`, `404`, `409` `BOOKING_NOT_CANCELLABLE` (already seated/completed/cancelled), `409` `BOOKING_CUTOFF_PASSED` (less than 2 hours to go - guest must phone).

---

## 4. Staff endpoints
All require `Authorization: Bearer <token>` except login. Missing/expired token -> `401`; role too low -> `403`.

### 4.1 Auth

**`POST /staff/auth/login`** - public, rate limited 5 attempts/min per IP.
Request `{ "email": "ayesha@spiceroute.example", "password": "..." }`
`200` `{ "token": "...", "expires_in": 28800, "user": { "id": 1, "name": "Ayesha Khan", "role": "admin" } }`
Errors: `422` missing fields; `401` wrong email/password or inactive account (same message for both); `429` (more than 5 tries a minute from one IP, or `TOO_MANY_ATTEMPTS` after 5 wrong passwords for one account, locked for 15 minutes, with `Retry-After`).

**`POST /staff/auth/logout`** -> `204`.
**`GET /staff/me`** -> `200` `{ "id": 1, "name": "...", "email": "...", "role": "admin" }`.

### 4.2 Bookings (all roles)

**`GET /staff/bookings`**
Query (all optional): `date`, `from`, `to`, `slot_id`, `status`, `source` (`online|phone|walk_in`), `q` (search name/phone/reference), `page`, `per_page`.
`200` list of full booking objects:
```json
{ "data": [ { "id": 12, "reference_code": "SR-7K3Q9X", "slot_id": 41, "date": "2026-12-20", "start_time": "19:30",
  "table": { "id": 9, "label": "T09" }, "source": "online", "status": "confirmed", "party_size": 4,
  "guest_name": "Hassan Hussain", "guest_phone": "+923000000808", "guest_email": null,
  "special_requests": null, "created_by": null, "created_at": "2026-12-15T10:15:00+05:00" } ],
  "meta": { "page": 1, "per_page": 20, "total": 1 } }
```
Errors: `400` bad query value, `401`.

**`GET /staff/bookings/{id}`** -> `200` booking + `"history": [ { "from_status", "to_status", "changed_by", "changed_at" } ]`; `404`.

**`POST /staff/bookings`** - create a phone or walk-in booking.
Request `{ "slot_id": 41, "party_size": 2, "source": "walk_in", "guest_name": "Walk-in guest", "guest_phone": "03000000001", "table_id": 3, "special_requests": null }`
Validation: same as 3.2 except: `source` required (`phone` or `walk_in` only), **no 2-hour cutoff and no 12-guest cap** for staff (cap is 20), `guest_phone` optional for `walk_in`, optional `table_id` must exist, be active, have `capacity >= party_size`, and not already hold another active booking in the same slot.
`201` booking object (no `manage_token`). Errors: `422`, `404`, `409` (`SLOT_FULL`, `TABLE_TAKEN`, `SLOT_CLOSED`).

**`PATCH /staff/bookings/{id}`** - edit `party_size`, `slot_id`, `table_id`, `guest_name`, `guest_phone`, `guest_email`, `special_requests`. Same rules as above; only `confirmed` or `seated` bookings can be edited.
`200` booking; `404`; `409` `BOOKING_NOT_EDITABLE`, `SLOT_FULL`, `TABLE_TAKEN`; `422`.

**`POST /staff/bookings/{id}/status`** - move through the lifecycle.
Request `{ "status": "seated", "table_id": 9 }` (`table_id` required when going to `seated` if none assigned; `reason` optional for `cancelled`).

Allowed transitions

| From | To |
|---|---|
| confirmed | seated, cancelled, no_show |
| seated | completed |
| completed / cancelled / no_show | (none - final) |

`200` booking object. Errors: `422` unknown status; `409` `INVALID_TRANSITION`, `TABLE_TAKEN`; `404`.
`cancelled` and `no_show` release the seats back to the slot.

### 4.3 Slots (`manager`, `admin` to write; `host` can read)

**`GET /staff/slots?from=&to=`** -> `200` `{ "data": [ { "id": 41, "date": "2026-12-20", "start_time": "19:30", "end_time": "21:00", "seats_total": 56, "seats_booked": 34, "is_closed": false } ] }`. `from`/`to` required, max 31-day range (`400` otherwise).

**`POST /staff/slots`** - bulk create seatings for a date range.
Request `{ "from": "2026-12-21", "to": "2027-01-03", "seatings": [ { "start_time": "18:00", "end_time": "19:30" } ], "seats_total": 56, "skip_weekdays": [1] }`
Validation: `from <= to`, range <= 60 days, `end_time > start_time`, seatings in the same day must not overlap, `seats_total` 1-500, `skip_weekdays` values 0-6 (0 = Sunday). Existing (date, start_time) pairs are skipped, not overwritten.
`201` `{ "created": 12, "skipped_existing": 2 }`. Errors: `403` (host), `422`.

**`PATCH /staff/slots/{id}`** - `{ "seats_total": 40 }` and/or `{ "is_closed": true }`.
Validation: `seats_total` cannot be lower than current `seats_booked` (`409` `SEATS_BELOW_BOOKED`). Closing a slot with active bookings is allowed; existing bookings are kept and listed for staff to phone.
`200` slot; `404`; `403`; `422`.

### 4.4 Tables (`manager`, `admin` to write)

**`GET /staff/tables`** -> `200` `{ "data": [ { "id": 9, "label": "T09", "area": "indoor", "capacity": 4, "is_active": true } ] }`
**`POST /staff/tables`** `{ "label": "T15", "area": "outdoor", "capacity": 6 }` -> `201` table. Validation: `label` unique 2-10 chars; `area` in `indoor|outdoor|family|private`; `capacity` 1-20. Errors `409` `LABEL_EXISTS`, `422`, `403`.
**`PATCH /staff/tables/{id}`** - change `area`, `capacity`, `is_active`. `409` `TABLE_IN_USE` if deactivating or shrinking a table that has a future active booking it can no longer fit. Tables are never deleted (history stays valid).

### 4.5 Staff users (`admin` only)

**`GET /staff/users`** -> `200` list (never returns `password_hash`).
**`POST /staff/users`** `{ "name": "Sana Iqbal", "email": "sana@spiceroute.example", "role": "host", "password": "..." }` -> `201`. Validation: email valid + unique (`409` `EMAIL_EXISTS`), role in `admin|manager|host`, password min 10 chars with a letter and a digit.
**`PATCH /staff/users/{id}`** - `name`, `role`, `is_active`, `password`. An admin cannot deactivate or demote themselves (`409` `CANNOT_MODIFY_SELF`). Users are deactivated, never deleted (bookings reference them).

---

## 5. Architecture decision

### ADR-1: Availability is stored as pre-generated slots with a seat counter

**Decision.** The restaurant publishes fixed 90-minute seatings (`availability_slots`). Each row holds `seats_total` and `seats_booked`. A booking attaches to one slot and increases the counter inside the same database transaction. The database also has `CHECK (seats_booked <= seats_total)`.

**Alternative rejected.** Store only opening hours and bookings, then *compute* availability on every request (sum of overlapping bookings vs. table capacity).

**Why we chose slots (in plain words).**
- Reading availability is one simple query on one date - fast and easy for a new developer to understand.
- Overbooking is blocked by the database itself, even if two guests click "book" at the same second.
- Staff can close one lunch, reduce seats for a private event, or add a special seating by editing one row.

**What we pay for it (trade-offs).**
- Someone must create slots ahead of time (`POST /staff/slots`, or a nightly job). A date with no slots shows no availability.
- `seats_booked` is a copy of information that also exists in the bookings table. Every cancel, edit and no-show must update it in the same transaction, otherwise it drifts. The seed script verifies the counters match the bookings.
- Seatings are fixed (no "7:45 pm for a 100-minute dinner") and counted in seats, not exact tables, so table assignment is still done by staff at seating time.

**When to revisit.** If the restaurant wants flexible durations or online table choice, move to computed availability with table-level conflict checks.

### ADR-2 (short): One `bookings` table for online, phone and walk-in
A `source` column tells them apart instead of separate tables. Reports, capacity counting and the status lifecycle are written once. The cost is that walk-ins carry some unused columns (`guest_email`, `manage_token_hash`), which stay empty or are filled with a random unused value.

## 6. Out of scope for v1
Online payments or deposits, SMS/WhatsApp reminders, waiting list, menu endpoints, multi-branch support.
