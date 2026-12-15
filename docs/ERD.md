# Entity Relationship Diagram

```mermaid
erDiagram
  staff_users ||--o{ bookings : "created_by (phone / walk-in)"
  staff_users ||--o{ booking_status_log : "changed_by"
  availability_slots ||--o{ bookings : "slot_id"
  dining_tables |o--o{ bookings : "table_id (assigned by staff)"
  bookings ||--o{ booking_status_log : "booking_id"

  staff_users { int id PK  text email UK  text role  int is_active }
  dining_tables { int id PK  text label UK  text area  int capacity  int is_active }
  availability_slots { int id PK  text slot_date  text start_time  text end_time  int seats_total  int seats_booked  int is_closed }
  bookings { int id PK  text reference_code UK  text manage_token_hash  int slot_id FK  int table_id FK  text source  text status  int party_size  text guest_name  text guest_phone }
  booking_status_log { int id PK  int booking_id FK  text from_status  text to_status  int changed_by FK }
```

**Reading it:** a *slot* is one seating on one date (e.g. 2026-12-20 19:30-21:00). Many *bookings* point to one slot.
A booking gets a physical *dining table* only when staff seat the guest, so `table_id` starts as NULL.
Every status change is written to `booking_status_log`.
