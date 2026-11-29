-- Scheduling: clients, services and appointments.
-- An appointment row is either one visit (recurrence NULL) or a repeating series
-- stored as a rule (see packages/core/src/recurrence.ts). Series are expanded on
-- demand, so a series with no end never runs out.

ALTER TABLE businesses ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';

CREATE TABLE clients (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name_enc     text NOT NULL,
  phone_enc    text,
  email_enc    text,
  archived_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clients_business_idx ON clients(business_id);

CREATE TABLE services (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name              text NOT NULL,
  duration_minutes  integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 720),
  price_cents       integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX services_business_idx ON services(business_id);

CREATE TABLE appointments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  staff_user_id     uuid NOT NULL REFERENCES users(id),
  client_id         uuid NOT NULL REFERENCES clients(id),
  service_id        uuid REFERENCES services(id),
  start_date        text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  start_minute      integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  duration_minutes  integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 720),
  recurrence        jsonb,
  skip_dates        text[] NOT NULL DEFAULT '{}',
  cancelled_at      timestamptz,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX appointments_staff_idx ON appointments(business_id, staff_user_id) WHERE cancelled_at IS NULL;
CREATE INDEX appointments_client_idx ON appointments(client_id) WHERE cancelled_at IS NULL;
