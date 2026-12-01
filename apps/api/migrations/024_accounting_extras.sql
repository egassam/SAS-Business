-- Accounting extras: repeating expenses (rent, subscriptions), receipt photos,
-- and a mileage log.

-- A repeating expense adds a normal expense on each date it falls on (up to today),
-- once: the unique index means a date is never added twice, even if that expense
-- was removed later. Vendor and note are encrypted, as on expenses.
CREATE TABLE expense_repeats (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  frequency       text NOT NULL CHECK (frequency IN ('weekly','monthly','yearly')),
  start_date      text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  end_date        text CHECK (end_date ~ '^\d{4}-\d{2}-\d{2}$'),
  posted_through  text CHECK (posted_through ~ '^\d{4}-\d{2}-\d{2}$'),
  category        text NOT NULL,
  amount_cents    integer NOT NULL CHECK (amount_cents > 0),
  method          text NOT NULL CHECK (method IN ('card','bank','cash','check','venmo','cashapp','other')),
  vendor_enc      text,
  note_enc        text,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX expense_repeats_business_idx ON expense_repeats(business_id);
ALTER TABLE expenses ADD COLUMN repeat_id uuid REFERENCES expense_repeats(id);
ALTER TABLE expenses ALTER COLUMN created_by DROP NOT NULL; -- added by a repeat, not a person
CREATE UNIQUE INDEX expenses_repeat_once_idx ON expenses(repeat_id, expense_date) WHERE repeat_id IS NOT NULL;

-- Receipt photos or PDFs for an expense, encrypted as whole files.
CREATE TABLE expense_receipts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  expense_id   uuid NOT NULL REFERENCES expenses(id),
  mime         text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp','image/heic','application/pdf')),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  file_enc     bytea NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX expense_receipts_expense_idx ON expense_receipts(expense_id) WHERE deleted_at IS NULL;

-- Mileage: miles in tenths, the rate in tenths of a cent per mile (copied onto each
-- trip, so changing the rate later never changes past trips). The purpose may name
-- a client (a home visit), so it is encrypted.
ALTER TABLE businesses ADD COLUMN mileage_rate_tenth_cents integer NOT NULL DEFAULT 700 CHECK (mileage_rate_tenth_cents BETWEEN 1 AND 5000);
CREATE TABLE mileage_trips (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  trip_date         text NOT NULL CHECK (trip_date ~ '^\d{4}-\d{2}-\d{2}$'),
  miles_tenths      integer NOT NULL CHECK (miles_tenths BETWEEN 1 AND 99999),
  rate_tenth_cents  integer NOT NULL CHECK (rate_tenth_cents BETWEEN 1 AND 5000),
  purpose_enc       text NOT NULL,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);
CREATE INDEX mileage_trips_business_date_idx ON mileage_trips(business_id, trip_date) WHERE deleted_at IS NULL;
