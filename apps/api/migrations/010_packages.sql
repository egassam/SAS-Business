-- Packages: prepaid sessions (for example a 10-pack). Money received for a
-- package is a liability (owed to the client as sessions) until a session is
-- used; each use moves that session's value into earned revenue.
CREATE TABLE package_types (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL,
  sessions     integer NOT NULL CHECK (sessions BETWEEN 1 AND 100),
  price_cents  integer NOT NULL CHECK (price_cents >= 0),
  service_ids  uuid[] NOT NULL DEFAULT '{}',
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX package_types_business_idx ON package_types(business_id);

CREATE TABLE client_packages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id        uuid NOT NULL REFERENCES clients(id),
  package_type_id  uuid REFERENCES package_types(id),
  name             text NOT NULL,
  sessions_total   integer NOT NULL CHECK (sessions_total BETWEEN 1 AND 1000),
  price_cents      integer NOT NULL CHECK (price_cents >= 0),
  service_ids      uuid[] NOT NULL DEFAULT '{}',
  source           text NOT NULL CHECK (source IN ('sale','opening')),
  sale_id          uuid REFERENCES sales(id),
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_date     text NOT NULL CHECK (created_date ~ '^\d{4}-\d{2}-\d{2}$'),
  closed_at        timestamptz,
  closed_date      text,
  refunded_cents   integer NOT NULL DEFAULT 0,
  kept_cents       integer NOT NULL DEFAULT 0
);
CREATE INDEX client_packages_client_idx ON client_packages(client_id);
CREATE INDEX client_packages_business_idx ON client_packages(business_id);

-- Uses (+1) and returns (-1) of sessions, with their exact value.
CREATE TABLE package_redemptions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_package_id  uuid NOT NULL REFERENCES client_packages(id),
  sale_id            uuid REFERENCES sales(id),
  sessions           integer NOT NULL CHECK (sessions IN (1, -1)),
  value_cents        integer NOT NULL,
  redeemed_date      text NOT NULL CHECK (redeemed_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX package_redemptions_pkg_idx ON package_redemptions(client_package_id);

-- Money paid back for unused sessions.
CREATE TABLE package_refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_package_id  uuid NOT NULL REFERENCES client_packages(id),
  method             text NOT NULL CHECK (method IN ('cash','check','venmo','cashapp','card_external','other')),
  amount_cents       integer NOT NULL CHECK (amount_cents >= 0),
  refund_date        text NOT NULL CHECK (refund_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_kind_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_kind_check CHECK (kind IN ('service','product','custom','package'));
ALTER TABLE sale_lines ADD COLUMN package_type_id uuid REFERENCES package_types(id);

ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package'));
ALTER TABLE sale_payments ADD COLUMN client_package_id uuid REFERENCES client_packages(id);

ALTER TABLE sale_refunds DROP CONSTRAINT sale_refunds_method_check;
ALTER TABLE sale_refunds ADD CONSTRAINT sale_refunds_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package'));

-- Keep payments in the order they were taken (for receipts).
ALTER TABLE sale_payments ADD COLUMN seq bigserial;
