# Spice Route Restaurant - Booking API and Web Client

A booking site in one repository: a **REST API** (Node.js + Express, SQLite via Node's built-in `node:sqlite`) and a **web client** (plain HTML, CSS and JavaScript, no build step) that talks only to that API.

| Page | URL | For |
|---|---|---|
| Guest booking page | http://localhost:3000/ | pick a date, see free seatings, book, get a confirmation code |
| Staff dashboard | http://localhost:3000/staff | log in, search, filter by date and status, page through bookings, cancel one |
| API | http://localhost:3000/api/v1/... | used by both pages ([endpoint list](#endpoints-built)) |

- **Design:** [API design document](docs/API_DESIGN.md) - [ERD](docs/ERD.md) - [SQL migrations](db/migrations)
- **Security:** [security review note](docs/SECURITY_REVIEW.md) (what was checked, found, fixed, and what risk remains).
- **Architecture decision:** availability is stored as pre-generated slots with a seat counter ([why and trade-off](docs/API_DESIGN.md#5-architecture-decision)).

> **Sample data notice:** everything created by `scripts/seed.js` is **generated sample data** (invented names, `+923000...` phone numbers, `@example.test` emails, rows marked `is_sample = 1`). Sample staff password for all accounts: `ChangeMe123!` - never use it in production.

## Run the API and the client together
The Express server serves the client files from `public/` as well as the API, so **one command starts both** and the pages call the API on the same address (no CORS setup, no second server).

```bash
npm install            # installs express only
npm run db:reset       # creates db/spice_route.db and loads generated sample data
npm start              # API + client on http://localhost:3000
```
Open http://localhost:3000/ for guests and http://localhost:3000/staff for staff. Staff login (sample data): `sana@spiceroute.example` / `ChangeMe123!`.

## Other commands
Needs Node 22.5 or newer (`node -v`).
```bash
npm start              # PORT=4000 npm start to use another port
npm test               # 43 automated tests on a temporary database (see Tests below)
npm run test:coverage  # the same tests, with a line-coverage table
npm run verify         # checks the sample data is consistent
```
Sample staff logins (all use `ChangeMe123!`): `ayesha@spiceroute.example` (admin), `bilal@spiceroute.example` (manager), `sana@spiceroute.example` (host).

## The web client

### Guest page (`/`)
1. Pick a **date** (today to 60 days ahead) and the **number of guests**. The page asks `GET /availability` and lists the free seatings for lunch and dinner, with a small bar showing how full each one is. Seatings that are full or too close to start are shown greyed out.
2. Choose a seating, then fill in name, mobile number, optional email and requests. The form checks the same rules as the API and shows the message next to the field.
3. **Confirm booking** calls `POST /bookings`. The page then shows the **booking code returned by the API** (for example `SR-WVCSM3`) and the one-time booking token. Reloading the page keeps the confirmation for the rest of the tab session.
4. "Already booked?" at the bottom looks up a booking with its code and token and can cancel it.

![Guest booking page](docs/screenshots/guest-booking.png)
![Confirmation with the booking code returned by the API](docs/screenshots/guest-confirmation.png)

### Staff page (`/staff`)
- Shows a **login form** first. A wrong password shows an inline message. After login the token is kept in `sessionStorage` (it is gone when the tab closes) and sent as `Authorization: Bearer ...`.
- The bookings table supports **search** (name, phone or code, with a short delay while typing), a **date filter** (starts on today; "All dates" clears it), a **status filter**, a choice of 10/20/50 rows and **Previous / Next paging** with "Showing 21-40 of 220".
- **Cancel** opens a confirmation box with an optional reason and calls `POST /staff/bookings/{id}/status`. Only confirmed bookings show the button.
- If the token is missing, wrong or expired, any call that returns `401` sends the person back to the login form with "Your session ended. Sign in again."

![Staff login](docs/screenshots/staff-login.png)
![Staff bookings table with search, date filter and paging](docs/screenshots/staff-bookings.png)

### Loading, empty and error states
Every API call shows one of these, so the page is never blank:

| State | What the person sees | Screenshot |
|---|---|---|
| Loading | a spinner with text ("Checking free seatings...", "Loading bookings...") and disabled buttons while saving | - |
| Empty | a plain message and a next step ("No seatings for this day", "See tomorrow", "No bookings match these filters", "Clear filters") | [guest](docs/screenshots/guest-empty-state.png), [staff](docs/screenshots/staff-empty-state.png) |
| Error | the API's message (or "Can't reach the booking server" when offline), the `request_id` to quote, and a **Try again** button. A server crash (`5xx`) shows a calm generic message instead of technical details. | [guest](docs/screenshots/guest-error-state.png), [staff](docs/screenshots/staff-error-state.png) |

Phone width works too: [mobile screenshot](docs/screenshots/guest-mobile.png).

### How the client is built
- `public/index.html`, `public/staff.html`, `public/css/app.css` and four small ES modules in `public/js/`: `api.js` (the only code that calls `fetch`, turns every failure into one error type), `ui.js` (DOM helpers, loading/empty/error blocks, dialog, toasts), `guest.js`, `staff.js`.
- Text from the API is always inserted with `textContent`, never `innerHTML`, so booking notes cannot inject HTML. The server also sends a strict `Content-Security-Policy` (only scripts and styles from the same site).
- The screenshots were taken from the running app with a headless browser, on generated sample data. The browser run also checked the whole flow: booking, cancelling, search, date filter, paging, failing requests and an expired token.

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
- Rate limits: login 5/min, create booking 10/hour, public routes 60/min per IP (`429`). On top of that, **5 wrong passwords lock one account for 15 minutes** (`429 TOO_MANY_ATTEMPTS`), so rotating IP addresses does not help a password guesser.
- **Responses** carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; no CORS headers are sent, so other websites cannot read the API from a browser.
- **Inputs:** unknown fields are rejected (no mass assignment), control characters are rejected, and every SQL value is a bound parameter. Staff search treats `%` and `_` as plain text.
- **Review:** see the [security review note](docs/SECURITY_REVIEW.md) for what was checked, what was found, what was fixed and which risks remain.

## Request logging
Every request writes one JSON line, with a `request_id` that is also returned in the `X-Request-Id` header and in every error body. A client may send its own `X-Request-Id` (letters, digits, `. _ -`, max 64) and it will be reused.
```json
{"time":"2026-12-23T07:44:20.918Z","level":"warn","request_id":"a107afee-e226-4cdc-b4d3-e35d299ed7c6","method":"GET","path":"/api/v1/availability","status":400,"duration_ms":1.6,"ip":"127.0.0.1","staff_id":null,"error_code":"INVALID_QUERY"}
```
To trace a failure: take the `request_id` from the error body, search the log for it. Unexpected `500` errors log the real message and stack under the same `request_id`, but the client only sees a generic message. Passwords, tokens and request bodies are never logged.

## Tests
One command runs everything:
```bash
npm test
```
It starts the real app on a temporary database (sample data) and calls it over HTTP. No setup, no server to start first. It needs Node 22.5 or newer. Current result: **43 tests, 43 passed, 0 failed** (about 5 seconds).

```
✔ health and unknown routes
✔ web client is served by the same server, with a strict CSP
✔ availability: success and every bad input
✔ guest booking life cycle: create, view, edit, cancel
✔ create booking: validation errors list every bad field
✔ create booking: missing slot, duplicate, full, closed and cutoff
✔ staff auth: login, hashed passwords, token required, logout
✔ staff role check: only admin can list users
✔ staff bookings: list filters, errors, get, edit, status flow
✔ request id: generated, echoed, in error bodies and in logs
✔ rate limit returns 429 with Retry-After
✔ flow: guest books -> slot no longer offered -> staff sees it -> staff cancels -> slot offered again
✔ flow: guest cancels their own booking and the seats return
✔ slot already taken: simultaneous requests never overbook
✔ bad input is rejected with the right status and changes nothing
✔ missing or wrong token is rejected, for guests and for staff
✔ cancel returns the real cancellation time (regression: it was read in the server's local time zone)
✔ A1 authorisation: every staff route rejects a missing, malformed or unknown token
✔ A2 authorisation: roles are enforced (admin-only route)
✔ A3 authorisation: deactivated staff and expired sessions are locked out immediately
✔ A4 authorisation: a guest token only opens its own booking
✔ B1 mass assignment: guests cannot set server-controlled fields when creating a booking
✔ B2 mass assignment: names that exist on every JavaScript object are rejected as unknown fields
✔ B3 mass assignment: guests cannot change protected fields when updating a booking
✔ B4 mass assignment: staff cannot overwrite identity, status or ownership fields through edit or create
✔ C1 robustness: removing a phone number is a clean 422 on online bookings, never a 500
✔ D1 injection: SQL in the staff search box is treated as plain text
✔ D2 injection: LIKE wildcards typed in search are matched literally
✔ D3 injection: every filter and path parameter is validated before it reaches the database
✔ D4 injection: hostile text is stored and returned exactly as typed (parameterised queries)
✔ D5 injection: control characters (including NUL, which cuts strings short in C code) are rejected in text fields
✔ E1 sessions: expired sessions are removed from the database at the next login
✔ E2 password guessing: 5 wrong passwords lock that account for a while, other accounts are unaffected
✔ E3 password guessing: a correct login resets the failure counter
✔ E4 passwords are compared exactly as typed (spaces are part of a password)
✔ F1 headers: API responses are not cacheable and not sniffed, and reveal no framework
✔ F2 CORS: no other website is allowed to read the API from a browser
✔ F3 errors: an unexpected server error shows no internals to the client, only to the log
✔ F4 size limits: an oversized body is refused with 413
✔ F5 logging: passwords, staff tokens and guest tokens never appear in the log
✔ F6 client: the web client never writes API text as HTML
✔ G1 secrets: the sample-data script refuses to run in production
✔ G2 secrets: the migrate script (which recreates the database) refuses to run in production and keeps the file
ℹ tests 43
ℹ pass 43
ℹ fail 0
```

What the three test files cover:

| File | Covers |
|---|---|
| `tests/flow.test.js` | the booking story end to end: guest books -> the slot is no longer offered -> staff finds the booking -> staff cancels -> the slot is offered again; guest cancel; six simultaneous requests for a 4-seat slot (never overbooks); every kind of bad input; missing or wrong tokens |
| `tests/api.test.js` | each endpoint: success, validation errors, missing records, conflicts, login, roles, request ids, rate limit, the web client files |
| `tests/security.test.js` | the security review: authorisation on every staff route, mass assignment, injection through search and filters, sessions and password guessing, headers, error leakage, logging, client HTML sinks, production safety. Test names start with the review item (A1, B2, D2...), see [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) |

`npm run test:coverage` prints a line-coverage table: every file in `src/` is at 100% of lines except `logger.js` (83%: tests use a custom log writer instead of the console one).

## Project layout
```
src/server.js, src/app.js     start-up, middleware order, JSON error handler
src/routes/public.js          guest endpoints
src/routes/staff.js           staff endpoints
src/services/bookings.js      booking rules (seats, cutoff, table, status flow) in transactions
src/auth.js                   password hashing, sessions, requireStaff / requireRole
src/validate.js, src/logger.js, src/ratelimit.js, src/time.js, src/db.js, src/errors.js
public/                       web client: index.html (guest), staff.html, css/app.css, js/*.js
docs/screenshots/             screenshots used in this README
db/migrations/                001 schema, 002 staff sessions
scripts/                      migrate, seed (generated sample data), verify
tests/                        flow.test.js, api.test.js, security.test.js, helpers.js
docs/                         API design document, ERD, SECURITY_REVIEW.md
```

## Windows note
The examples use bash quoting. On Windows use **Git Bash** (installed with Git) or Postman. In plain CMD, JSON needs double quotes escaped:
```bat
curl -X POST "http://localhost:3000/api/v1/bookings" -H "Content-Type: application/json" -d "{\"slot_id\":54,\"party_size\":4,\"guest_name\":\"Hassan Hussain\",\"guest_phone\":\"03000001234\"}"
```
