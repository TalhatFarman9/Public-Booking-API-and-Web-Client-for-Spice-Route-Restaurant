# Security review: Spice Route booking API

Reviewed by the author on 30 December 2026. Scope: everything in this repository that handles requests or secrets: the API routes (`src/routes`), booking rules (`src/services`), input validation, login and sessions, the web client in `public/`, the database scripts, and the one dependency (Express).

## How the review was done
1. Read every route and listed what it accepts, who may call it and what it does with the input.
2. For every check below, wrote an automated test **first** (`tests/security.test.js`, test names start with the item number) and ran it against the unchanged code.
3. Where the test failed, that was a finding. It was fixed in its own commit, the same test then passed, and the full suite stayed green.
4. Where the test passed straight away, the check is reported as "no issue found" and the test stays in the suite so the property cannot be lost later.

Result: **10 findings, all fixed** (none critical; none let an anonymous visitor read or change data directly), 20 checks with no issue, and 6 risks accepted or left for later (last section). `npm test`: 43 tests, all passing. `npm audit`: 0 known vulnerabilities.

Severity: **Medium** = could realistically be abused against the restaurant or its staff accounts. **Low** = small impact, hard to exploit, or a robustness problem.

## Findings and fixes

| # | Area | Finding | Severity | Fix | Commit | Test |
|---|---|---|---|---|---|---|
| 1 | Mass assignment | Request bodies are checked against a list of allowed fields, but the check used `name in rules`. That is also true for inherited names, so `{"constructor": 1}`, `toString` or `__proto__` passed the "unknown field" check and the booking was created (`201`). Not exploitable today, because only listed fields are ever copied, but the promise "unknown fields are rejected" was false, and one future `Object.assign(row, body)` would have turned it into a real hole. | Low | Use `Object.hasOwn(rules, key)`. Inherited names are now rejected like any other unknown field (`422`). | [`36c1e20`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/36c1e20d8f6fdbe805a94ae8f8f79a5ee7e05c7e) | B2 |
| 2 | Error handling | Staff edit with `{"guest_phone": null}` tried to write NULL into a NOT NULL column and returned `500 INTERNAL_ERROR`. No data leaked (the generic 500 body works, see F3), but any staff user could trigger a server error on demand, and it hides a real rule: online and phone bookings must keep a phone number. | Low | Return `422` with a clear message for online and phone bookings; walk-ins may clear the phone. | [`1c8f599`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/1c8f599e4315b2fc4d4165b639eb276ba95d3b1e) | C1 |
| 3 | Code review (not security) | The guest cancel response built `cancelled_at` with `Date.parse()` on SQLite's UTC text, which JavaScript reads as the **server's local time**. On a server in Pakistan time the answer was 5 hours wrong. | Low | Convert the stored UTC time explicitly (`isoFromDb`). | [`b488d91`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/b488d9164eee07388c77801e34ab1df3c54437a6) | "cancel returns the real cancellation time" |
| 4 | Injection (LIKE) | In the staff search box, `%` and `_` worked as wildcards: searching `%` listed every booking. Staff-only and no SQL injection (the value was a bound parameter), but search text should be data, not a pattern. | Low | Escape `\`, `%` and `_` and add `ESCAPE '\'` to the three LIKE conditions. | [`6a79c2e`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/6a79c2e67a95ff3d58fc80d5d9d38698227ca8ff) | D2 |
| 5 | Injection (NUL byte) | Search text containing a NUL character (`q=%00`) cut the LIKE pattern short and turned it into `%%`, which matched **every** booking (228 rows in the sample data). Same trick as finding 4, but needs no special characters. | Medium | Reject control characters (NUL, bell, escape...) in the search box (`400`) and in every text field of every request body (`422`). Normal line breaks and tabs in notes are still fine. | [`6a79c2e`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/6a79c2e67a95ff3d58fc80d5d9d38698227ca8ff) | D1, D3, D5 |
| 6 | Sessions | Expired staff sessions stayed in the database for ever. They could not be used to log in, but the table only grew, and it keeps token hashes longer than needed. | Low | Delete expired sessions whenever someone logs in. | [`6f5a167`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/6f5a1678e0a5cc39377f33d939eaeb0d02394090) | E1 |
| 7 | Password guessing | The only limit on logins was 5 per minute **per IP address**. An attacker who changes address could guess passwords for one account without any limit. | Medium | After 5 wrong passwords an account is locked for 15 minutes (`429 TOO_MANY_ATTEMPTS`, with `Retry-After`), even for the right password. A successful login resets the counter. Unknown emails are counted the same way, so the answer does not reveal which accounts exist. Trade-off: someone who knows an email can lock that person out for 15 minutes. | [`6f5a167`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/6f5a1678e0a5cc39377f33d939eaeb0d02394090) | E2, E3 |
| 8 | Passwords | The login validator trimmed the password, so a password that starts or ends with a space could never match its hash. | Low | Passwords are compared exactly as typed (no trimming). | [`6f5a167`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/6f5a1678e0a5cc39377f33d939eaeb0d02394090) | E4 |
| 9 | Response headers | API responses had no cache instruction. Responses that contain guest details (staff booking list, booking view) could be stored by a browser or shared cache. | Low | `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` on every `/api` response. | [`0c4ce6d`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/0c4ce6df26669a2f933c92de22b2816bd521b53e) | F1 |
| 10 | Default credentials | `scripts/seed.js` creates 4 staff accounts that all use the published sample password, and `scripts/migrate.js` **deletes the database file** each time it runs. Run on a real server by mistake, the first would leave default logins open and the second would wipe the bookings. | Medium (if deployed) | Both scripts stop with an error when `NODE_ENV=production`. | [`31728cd`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/31728cd2d36140c7ab3f5af42917163d5d8e09ea) | G1, G2 |

Added alongside, with no code change needed: the end-to-end booking-flow tests ([`e87a8eb`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/e87a8ebaaab0aba5e938bd53844330ec005333bd)) and the authorisation tests ([`76683a7`](https://github.com/TalhatFarman9/Public-Booking-API-and-Web-Client-for-Spice-Route-Restaurant/commit/76683a7c034d205ab3d554cf9fd98254a3619b73)).

## Checks that found no issue

| Item | Check | Result | Evidence (test) |
|---|---|---|---|
| A1 | **Missing authorisation on staff routes.** Every staff route called with no token, an empty `Bearer`, the wrong scheme, a random token and a well-formed fake token | All return `401 UNAUTHORIZED`. The test also reads `src/routes/staff.js` and fails if a staff route exists that is not in the test table, so a new route cannot be added without a decision about its authorisation. | A1 |
| A2 | Role check on the admin-only route | `host` and `manager` get `403`, `admin` gets `200` | A2 |
| A3 | Deactivated staff and expired sessions | An existing token stops working as soon as the account is deactivated or the session expires; login is refused | A3 |
| A4 | A guest token opening another guest's booking, or a staff token used as a guest token (and the reverse) | `404` / `401`, nothing changed. A wrong token and an unknown code give the same answer, so booking codes cannot be guessed. | A1, A4 |
| B1 | Mass assignment on **booking create** (guest): 13 server-controlled fields sent one by one (`status`, `source`, `created_by`, `id`, `reference_code`, `manage_token_hash`, `table_id`, `cancelled_at`...) | Every one is rejected with `422` and no booking is created; the stored row gets the server's values | B1 |
| B3 | Mass assignment on **booking update** (guest): protected fields and name/phone | `422`, the database row is byte-for-byte unchanged; allowed fields still work | B3 |
| B4 | Mass assignment on staff edit, staff create and the status endpoint | `422`; `created_by` comes from the login token, never from the body | B4 |
| D1 | SQL injection through search | Seven classic payloads (`' OR '1'='1`, `UNION SELECT password_hash...`, `DROP TABLE`...) match nothing, return no hashes, and the table is intact. The code review agrees: every value is a bound parameter, and the only built SQL text (the column names in an UPDATE) comes from the validated allow-list. | D1 |
| D3 | Injection through filters and ids | 19 hostile or invalid filter values (`status=confirmed' OR '1'='1`, `slot_id=1 OR 1=1`, `q[$ne]=x`, repeated parameters, `per_page=-1`...) and 6 hostile path ids all return `400`; hostile availability queries, booking codes and login bodies (including `{"$ne":""}`) are rejected or give `401`/`404`/`422`, never `500` | D3 |
| D4 | Hostile text saved by a guest (`Robert'); DROP TABLE bookings;--`, `<img onerror=...>`) | Stored and returned exactly as typed, always as `application/json`. The web client writes API text with `textContent` only, and the page has a strict Content-Security-Policy. | D4, F6 |
| F2 | CORS | No `Access-Control-Allow-*` header, so another website cannot read the API from a visitor's browser. CSRF does not apply: tokens travel in headers, not cookies. | F2 |
| F3 | Error leakage | A forced database failure returns a generic `500` with a request id; the message and stack trace go only to the log, under the same id | F3 |
| F4 | Large bodies | Over 10 KB is refused with `413` | F4 |
| F5 | Secrets in logs | Passwords, staff tokens and guest tokens never appear in the request log | F5 |
| F6 | HTML sinks in the client | No `innerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or inline scripts anywhere in `public/`; the test keeps it that way | F6 |
| - | Password storage | scrypt with a random salt per user; compared in constant time; unknown emails still do one hash so timing does not reveal which emails exist | api.test.js |
| - | Token storage | Staff and guest tokens are random 128 to 256 bit values; only their SHA-256 hash is stored | api.test.js |
| - | Overbooking under load | Six simultaneous requests for a 4-seat slot: exactly two succeed | flow.test.js |
| - | Request body shape | Arrays, text, numbers as strings, null for required fields: all `422` | flow.test.js |
| - | Dependencies | `npm audit`: found 0 vulnerabilities (one dependency, Express 4) | - |

## Risks accepted or left for later
1. **Booking hoarding.** Anyone can book with someone else's phone number, because the phone is not verified (no SMS code). The only brakes are 10 bookings per hour per IP and one active booking per phone per seating. Also, the `DUPLICATE_BOOKING` answer tells a stranger that a given phone number already has a booking in a seating. Suggested next step: SMS or email confirmation, and a cap on active bookings per phone.
2. **Rate limits live in server memory, per IP address.** They reset when the server restarts, are not shared between several server processes, and behind a reverse proxy every visitor looks like one address until `trust proxy` is configured. Fine for one restaurant on one server; use a shared store (for example Redis) if it grows.
3. **The staff token is kept in `sessionStorage`.** A cross-site-scripting bug would expose it. Mitigations: no HTML is built from API text, strict Content-Security-Policy, no third-party scripts, 8 hour expiry, token disappears when the tab closes. An HttpOnly cookie would be stronger but then needs CSRF protection.
4. **HTTPS is not handled by the app.** It must run behind a TLS-terminating reverse proxy (with HSTS). Over plain HTTP, tokens and passwords are readable on the network.
5. **Roles are coarse.** Every staff role can create, edit and cancel any booking; only the user list is admin-only. Slot, table and staff-user management endpoints are designed but not built; when they are added, test A1 will fail until each new route is listed, which forces a decision about who may call it. There is no endpoint to create staff accounts yet, so the sample accounts must be replaced by real ones directly in the database, with strong passwords, before any real use.
6. **Personal data.** Names, phone numbers and emails are stored in a plain SQLite file with no encryption at rest, no retention rule and no audit trail for edits (status changes are logged with the staff id). The file needs OS-level permissions and backups.

## Run the checks yourself
```bash
npm test                 # all 43 tests, including every item above
npm run test:coverage    # adds a line-coverage table
npm audit                # dependency check
```
