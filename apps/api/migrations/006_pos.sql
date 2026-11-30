-- Point of sale. Sales are never edited or deleted; corrections are refunds.
ALTER TABLE services ADD COLUMN taxable boolean NOT NULL DEFAULT false;

ALTER TABLE businesses
  ADD COLUMN tax_rate_bps   integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 3000),
  ADD COLUMN venmo_username text,
  ADD COLUMN cashtag        text;

CREATE TABLE products (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL,
  price_cents  integer NOT NULL CHECK (price_cents >= 0),
  taxable      boolean NOT NULL DEFAULT true,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_business_idx ON products(business_id);

CREATE TABLE sales (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  receipt_number        integer NOT NULL,
  client_id             uuid REFERENCES clients(id),
  appointment_id        uuid REFERENCES appointments(id),
  visit_date            text CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  sale_date             text NOT NULL CHECK (sale_date ~ '^\d{4}-\d{2}-\d{2}$'),
  subtotal_cents        integer NOT NULL,
  discount_cents        integer NOT NULL,
  order_discount_cents  integer NOT NULL,
  tax_rate_bps          integer NOT NULL,
  tax_cents             integer NOT NULL,
  tip_cents             integer NOT NULL,
  total_cents           integer NOT NULL,
  change_cents          integer NOT NULL DEFAULT 0,
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, receipt_number)
);
CREATE INDEX sales_business_date_idx ON sales(business_id, sale_date);
CREATE INDEX sales_visit_idx ON sales(appointment_id, visit_date);

CREATE TABLE sale_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id         uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  position        integer NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('service','product','custom')),
  name            text NOT NULL,
  unit_cents      integer NOT NULL,
  quantity        integer NOT NULL,
  taxable         boolean NOT NULL,
  discount_cents  integer NOT NULL DEFAULT 0,
  service_id      uuid REFERENCES services(id),
  product_id      uuid REFERENCES products(id)
);

CREATE TABLE sale_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id         uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method          text NOT NULL CHECK (method IN ('cash','check','venmo','cashapp','card_external','other')),
  amount_cents    integer NOT NULL CHECK (amount_cents > 0),
  tendered_cents  integer,
  reference_enc   text
);

CREATE TABLE sale_refunds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id       uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method        text NOT NULL CHECK (method IN ('cash','check','venmo','cashapp','card_external','other')),
  amount_cents  integer NOT NULL CHECK (amount_cents > 0),
  reason_enc    text,
  refund_date   text NOT NULL CHECK (refund_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sale_refunds_sale_idx ON sale_refunds(sale_id);
