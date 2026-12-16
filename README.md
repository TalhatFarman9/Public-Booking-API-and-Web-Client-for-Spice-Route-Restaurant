# Spice Route Restaurant - Booking Data Model and API Design

Design-first repo for the Spice Route booking service: database schema, a seed script and the public API contract.
Stack: **Node.js + SQLite** (Node's built-in `node:sqlite`, no extra packages). The API itself is not implemented yet - the design is written so a new developer can start coding against it.

## Read this first
- **[API design document](docs/API_DESIGN.md)** - every endpoint with method, path, request body, response body, status codes and validation rules, plus the architecture decision and its trade-off.
- [ERD (tables and relationships)](docs/ERD.md)
- [SQL schema / migration](db/migrations/001_create_schema.sql)

## Tables
`staff_users`, `dining_tables`, `availability_slots`, `bookings`, `booking_status_log`

## Architecture decision (summary)
Availability is stored as **pre-generated slots with a seat counter** instead of being computed on the fly. Fast reads and no overbooking; the price is that slots must be created ahead of time and the counter must be kept in sync. Full explanation: [API_DESIGN.md section 5](docs/API_DESIGN.md#5-architecture-decision).

## Run it
```bash
npm run db:reset      # = npm run migrate + npm run seed
```

Check that the sample data is consistent:
```bash
npm run verify
```

This creates `db/spice_route.db` (SQLite, git-ignored). Needs Node 22.5 or newer (`node -v`). No `npm install` needed yet.

## Sample data notice
**All data created by `scripts/seed.js` is generated sample data.** Names, phone numbers (`+923000000xxx`), emails (`@example.test`) and bookings are invented by a script with a fixed random seed. Rows are marked `is_sample = 1`. The seed creates 4 staff users, 14 tables (56 seats), 110 slots (7 days back to 14 days ahead) and about 220 bookings. Sample staff password for all accounts: `ChangeMe123!` - never use it in production.

## Project layout
```
db/migrations/001_create_schema.sql   tables, constraints, indexes
scripts/migrate.js                    applies migrations (dev: recreates the DB)
scripts/seed.js                       generates and loads sample data
docs/API_DESIGN.md                    API contract + architecture decision
docs/ERD.md                           relationship diagram
```
