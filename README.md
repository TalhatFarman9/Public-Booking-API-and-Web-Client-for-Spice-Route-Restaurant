# Spice Route Restaurant - Booking API

REST API for guests to see free seatings and book a table, and for staff to manage the day's bookings.
Node.js + Express, SQLite (Node's built-in `node:sqlite`), no native packages to compile.

- **Design:** [API design document](docs/API_DESIGN.md) - [ERD](docs/ERD.md) - [SQL migrations](db/migrations)
- **Architecture decision:** availability is stored as pre-generated slots with a seat counter ([why and trade-off](docs/API_DESIGN.md#5-architecture-decision)).

> **Sample data notice:** everything created by `scripts/seed.js` is **generated sample data** (invented names, `+923000...` phone numbers, `@example.test` emails, rows marked `is_sample = 1`). Sample staff password for all accounts: `ChangeMe123!` - never use it in production.

## Run it
Needs Node 22.5 or newer (`node -v`).
```bash
npm install            # installs express only
npm run db:reset       # creates db/spice_route.db and loads generated sample data
npm start              # http://localhost:3000   (PORT=4000 npm start to change)
npm test               # 10 end-to-end tests on a temporary database
npm run verify         # checks the sample data is consistent
```
Sample staff logins (all use `ChangeMe123!`): `ayesha@spiceroute.example` (admin), `bilal@spiceroute.example` (manager), `sana@spiceroute.example` (host).

## Endpoints built
Base path `/api/v1`. JSON in, JSON out. Every response has an `X-Request-Id` header.

| Method and path | Who | Success | Error codes |
|---|---|---|---|
| `GET /availability?date=&party_size=` | guest | 200 | 400, 422, 429 |
| `POST /bookings` | guest | 201 | 400, 404, 409, 422, 429 |
| `GET /bookings/{ref}` | guest (token) | 200 | 401, 404 |
| `PATCH /bookings/{ref}` | guest (token) | 200 | 400, 401, 404, 409, 422 |
| `POST /bookings/{ref}/cancel` | guest (token) | 200 | 401, 404, 409 |
| `POST /staff/auth/login` | staff | 200 | 400, 401, 422, 429 |
| `POST /staff/auth/logout` | staff | 204 | 401 |
| `GET /staff/me` | staff | 200 | 401 |
| `GET /staff/bookings` | staff | 200 | 400, 401 |
| `GET /staff/bookings/{id}` | staff | 200 | 400, 401, 404 |
| `POST /staff/bookings` (phone / walk-in) | staff | 201 | 400, 401, 404, 409, 422 |
| `PATCH /staff/bookings/{id}` | staff | 200 | 400, 401, 404, 409, 422 |
| `POST /staff/bookings/{id}/status` | staff | 200 | 400, 401, 404, 409, 422 |
| `GET /staff/users` | admin only | 200 | 401, 403 |

Not built yet (designed in the API doc): slot, table and staff-user management.

### Status codes used
| Code | When |
|---|---|
| 200 / 201 / 204 | OK / created / done with no body |
| 400 | broken JSON (`INVALID_JSON`), bad query parameter (`INVALID_QUERY`), bad id in the URL (`INVALID_ID`) |
| 401 | no or wrong staff token (`UNAUTHORIZED`), wrong login (`INVALID_CREDENTIALS`), guest token missing (`MANAGE_TOKEN_REQUIRED`) |
| 403 | logged in but role not allowed (`FORBIDDEN`) |
| 404 | record not found (`BOOKING_NOT_FOUND`, `SLOT_NOT_FOUND`, `NOT_FOUND`) |
| 409 | rule conflict: `SLOT_FULL`, `SLOT_CLOSED`, `DUPLICATE_BOOKING`, `BOOKING_CUTOFF_PASSED`, `INVALID_TRANSITION`, `TABLE_TAKEN`, `TABLE_TOO_SMALL`, `BOOKING_NOT_EDITABLE`, `BOOKING_NOT_CANCELLABLE` |
| 413 / 422 / 429 / 500 | body too large / fields invalid (`VALIDATION_FAILED`) / rate limited (`RATE_LIMITED`) / unexpected error (`INTERNAL_ERROR`, details only in the log) |

### Error body (same shape everywhere)
```json
{ "error": { "code": "VALIDATION_FAILED", "message": "One or more fields are invalid",
             "details": [ { "field": "party_size", "issue": "must be between 1 and 12" } ],
             "request_id": "556d389b-045d-458b-8463-03be4ed23bd6" } }
```

## curl examples
Real responses from this API running on the sample data (ids, dates and tokens will differ on your machine; secrets are replaced with placeholders). Examples use bash syntax - see the Windows note at the end. Set `B=http://localhost:3000/api/v1` first.

### 1. Free seatings for a date - `200`
```bash
curl "$B/availability?date=2026-12-26&party_size=2"
```
```json
{"date":"2026-12-26","slots":[{"slot_id":53,"start_time":"18:00","end_time":"19:30","seats_left":47,"available":true},
                              {"slot_id":54,"start_time":"19:30","end_time":"21:00","seats_left":53,"available":true}]}
```
Bad date -> `400`:
```bash
curl "$B/availability?date=26-12-2026"
```
```json
{"error":{"code":"INVALID_QUERY","message":"One or more query parameters are invalid","details":[{"field":"date","issue":"is required and must be a real date like 2026-12-20"}],"request_id":"a107afee-e226-4cdc-b4d3-e35d299ed7c6"}}
```

### 2. Create a booking - `201`
```bash
curl -X POST "$B/bookings" -H "Content-Type: application/json" \
  -d '{"slot_id":54,"party_size":4,"guest_name":"Hassan Hussain","guest_phone":"0300 0001234","guest_email":"hassan@example.test","special_requests":"Birthday cake please"}'
```
```json
{ "reference_code": "SR-EEXYLT", "status": "confirmed",
  "slot": { "slot_id": 54, "date": "2026-12-26", "start_time": "19:30", "end_time": "21:00" },
  "party_size": 4, "guest_name": "Hassan Hussain", "guest_phone": "+923000001234",
  "special_requests": "Birthday cake please", "created_at": "2026-12-23T07:44:41.000Z",
  "manage_token": "<secret shown once>" }
```
Keep the `manage_token`: it is shown only here (the database stores a hash). Below, `$REF` is the reference and `$TOK` the token.

Bad input -> `422` (every wrong field is listed):
```bash
curl -X POST "$B/bookings" -H "Content-Type: application/json" -d '{"slot_id":54,"party_size":13,"guest_name":"A","guest_phone":"12345"}'
```
```json
{"error":{"code":"VALIDATION_FAILED","message":"One or more fields are invalid","details":[{"field":"party_size","issue":"must be between 1 and 12"},{"field":"guest_name","issue":"must be 2-80 characters"},{"field":"guest_phone","issue":"must be a Pakistani mobile number like 03001234567 or +923001234567"}],"request_id":"556d389b-045d-458b-8463-03be4ed23bd6"}}
```
Broken JSON -> `400`:
```bash
curl -X POST "$B/bookings" -H "Content-Type: application/json" -d '{"slot_id":'
```
```json
{"error":{"code":"INVALID_JSON","message":"Request body is not valid JSON","request_id":"e228afb5-57a6-412f-ba37-4fb7c24ec735"}}
```
Missing record -> `404`:
```bash
curl -X POST "$B/bookings" -H "Content-Type: application/json" -d '{"slot_id":99999,"party_size":2,"guest_name":"Ali Raza","guest_phone":"03001112223"}'
```
```json
{"error":{"code":"SLOT_NOT_FOUND","message":"Seating not found","request_id":"0491e124-800b-40ca-b3cc-5f804d698d1a"}}
```
Other `409` cases: `SLOT_FULL` (not enough seats), `SLOT_CLOSED`, `DUPLICATE_BOOKING` (same phone already booked this seating), `BOOKING_CUTOFF_PASSED` (less than 2 hours before the seating).

### 3. View, edit and cancel your booking
```bash
curl "$B/bookings/$REF" -H "X-Manage-Token: $TOK"                       # 200 (booking, without the token)
curl -X PATCH "$B/bookings/$REF" -H "X-Manage-Token: $TOK" -H "Content-Type: application/json" -d '{"party_size":5}'   # 200
curl -X POST "$B/bookings/$REF/cancel" -H "X-Manage-Token: $TOK" -H "Content-Type: application/json" -d '{"reason":"Plans changed"}'
```
Cancel -> `200` (the seats go back to the seating):
```json
{ "reference_code": "SR-EEXYLT", "status": "cancelled", "cancelled_at": "2026-12-23T07:44:41.000Z" }
```
Cancel again -> `409`:
```json
{"error":{"code":"BOOKING_NOT_CANCELLABLE","message":"This booking cannot be cancelled because it is cancelled","request_id":"391e71f7-bb8e-4333-ab1c-9eb81e505cf3"}}
```
Guests may not change name or phone online -> `422` `"unknown or not allowed field"`.

Missing token -> `401`, wrong token or unknown reference -> `404` (same answer, so references cannot be guessed):
```bash
curl "$B/bookings/$REF"
curl "$B/bookings/$REF" -H "X-Manage-Token: wrong"
```
```json
{"error":{"code":"MANAGE_TOKEN_REQUIRED","message":"Send your booking token in the X-Manage-Token header","request_id":"67d6ac0f-5b83-477d-bcc5-1e915e69ac11"}}
{"error":{"code":"BOOKING_NOT_FOUND","message":"Booking not found","request_id":"0463e8cb-248d-4ee4-81fc-b576a331d553"}}
```

### 4. Staff login - `200`
```bash
curl -X POST "$B/staff/auth/login" -H "Content-Type: application/json" -d '{"email":"sana@spiceroute.example","password":"ChangeMe123!"}'
```
```json
{ "token": "<64 hex characters>", "expires_in": 28800, "user": { "id": 3, "name": "Sana Iqbal", "role": "host" } }
```
Save it: `TOKEN=...`. Wrong password or unknown email -> `401` with the same message (no hint which one was wrong); empty fields -> `422`; more than 5 tries a minute -> `429` with `Retry-After`.
```json
{"error":{"code":"INVALID_CREDENTIALS","message":"Wrong email or password","request_id":"7ec29331-5f03-42e5-9b4e-28829a866784"}}
```

### 5. Staff-only endpoints reject calls without a valid token - `401`
```bash
curl "$B/staff/bookings"
```
```json
{"error":{"code":"UNAUTHORIZED","message":"A valid staff token is required","request_id":"58dd64a4-3356-4d1b-a5ed-fca26d457440"}}
```
The same `401` is returned for a made-up token, an expired token, or a token after logout.

### 6. Staff: list and manage the day's bookings
```bash
curl "$B/staff/bookings?date=2026-12-26&status=confirmed&per_page=2" -H "Authorization: Bearer $TOKEN"
```
`200` -> `{ "data": [ ...booking objects... ], "meta": { "page": 1, "per_page": 2, "total": 11 } }`.
Filters: `date`, `from`, `to`, `slot_id`, `status`, `source`, `q` (name, phone or reference), `page`, `per_page` (max 100). A bad value -> `400`:
```json
{"error":{"code":"INVALID_QUERY","message":"One or more query parameters are invalid","details":[{"field":"status","issue":"must be one of: confirmed, seated, completed, cancelled, no_show"}],"request_id":"54aa4dd2-c4ff-4a62-9b67-041925c107c7"}}
```
Add a walk-in -> `201`:
```bash
curl -X POST "$B/staff/bookings" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"slot_id":54,"party_size":2,"source":"walk_in","guest_name":"Walk-in guest"}'
```
Update a booking -> `200` (party size, table, guest details, notes; seats are moved or freed automatically):
```bash
curl -X PATCH "$B/staff/bookings/221" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"party_size":3,"special_requests":"High chair"}'
```
Move a booking through its life: `confirmed -> seated -> completed`, or `confirmed -> cancelled / no_show`:
```bash
curl -X POST "$B/staff/bookings/221/status" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"status":"seated","table_id":7}'
```
`200` with `"status":"seated"` and `"table":{"id":7,"label":"T07"}`. Wrong moves -> `409`:
```json
{"error":{"code":"TABLE_TOO_SMALL","message":"Table T01 seats 2, party is 3","request_id":"b707c885-265f-4dcc-876b-314d36f5c05d"}}
{"error":{"code":"INVALID_TRANSITION","message":"A seated booking cannot become cancelled","request_id":"c9656cac-23a6-4049-bc68-de0c7071d186"}}
```
Unknown id -> `404`:
```bash
curl "$B/staff/bookings/999999" -H "Authorization: Bearer $TOKEN"
```
```json
{"error":{"code":"BOOKING_NOT_FOUND","message":"Booking not found","request_id":"3e5e87f5-0bbe-4339-a00e-0c00d6602196"}}
```

### 7. Role check - `403`
Hosts cannot see the staff list; admins can:
```bash
curl "$B/staff/users" -H "Authorization: Bearer $HOST_TOKEN"
```
```json
{"error":{"code":"FORBIDDEN","message":"This action needs one of these roles: admin","request_id":"4b6e64e2-4f7d-45ba-bbea-c782f7892b49"}}
```
With the admin token -> `200` (never includes password hashes).

### 8. Logout - `204`
```bash
curl -X POST "$B/staff/auth/logout" -H "Authorization: Bearer $TOKEN"
```
The token stops working immediately (`GET /staff/me` -> `401`).

## How security works
- **Passwords** are stored as `scrypt$salt$hash` (Node `crypto.scrypt`, random salt per user), compared in constant time. Plain passwords are never stored or logged.
- **Staff tokens** are random 256-bit values valid for 8 hours. Only their SHA-256 hash is stored (`staff_sessions`), so a copied database cannot be used to log in.
- **Guest tokens** (`manage_token`) work the same way: shown once, hash stored.
- **Authentication vs authorisation:** `requireStaff` (is there a valid token? else `401`) runs on every `/staff` route except login; `requireRole('admin')` (is this role allowed? else `403`) guards admin routes.
- **No overbooking:** seats are reserved with one atomic SQL update inside a transaction, and the database also has `CHECK (seats_booked <= seats_total)`.
- Rate limits: login 5/min, create booking 10/hour, public routes 60/min per IP (`429`).

## Request logging
Every request writes one JSON line, with a `request_id` that is also returned in the `X-Request-Id` header and in every error body. A client may send its own `X-Request-Id` (letters, digits, `. _ -`, max 64) and it will be reused.
```json
{"time":"2026-12-23T07:44:20.918Z","level":"warn","request_id":"a107afee-e226-4cdc-b4d3-e35d299ed7c6","method":"GET","path":"/api/v1/availability","status":400,"duration_ms":1.6,"ip":"127.0.0.1","staff_id":null,"error_code":"INVALID_QUERY"}
```
To trace a failure: take the `request_id` from the error body, search the log for it. Unexpected `500` errors log the real message and stack under the same `request_id`, but the client only sees a generic message. Passwords, tokens and request bodies are never logged.

## Tests
`npm test` starts the real app on a temporary database and checks success cases and every failure case: bad input (`400`/`422`), missing records (`404`), conflicts (`409`), missing/invalid/expired tokens (`401`), wrong role (`403`), hashed passwords, request ids and rate limiting.

## Project layout
```
src/server.js, src/app.js     start-up, middleware order, JSON error handler
src/routes/public.js          guest endpoints
src/routes/staff.js           staff endpoints
src/services/bookings.js      booking rules (seats, cutoff, table, status flow) in transactions
src/auth.js                   password hashing, sessions, requireStaff / requireRole
src/validate.js, src/logger.js, src/ratelimit.js, src/time.js, src/db.js, src/errors.js
db/migrations/                001 schema, 002 staff sessions
scripts/                      migrate, seed (generated sample data), verify
tests/api.test.js             end-to-end tests
docs/                         API design document, ERD
```

## Windows note
The examples use bash quoting. On Windows use **Git Bash** (installed with Git) or Postman. In plain CMD, JSON needs double quotes escaped:
```bat
curl -X POST "http://localhost:3000/api/v1/bookings" -H "Content-Type: application/json" -d "{\"slot_id\":54,\"party_size\":4,\"guest_name\":\"Hassan Hussain\",\"guest_phone\":\"03000001234\"}"
```
