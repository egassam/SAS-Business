-- A client's own prices: what this client pays for a service or a package, when it
-- differs from the usual price. Filled in at checkout and on invoices; can still be
-- changed there. Ids and amounts only.
CREATE TABLE client_prices (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  item_kind    text NOT NULL CHECK (item_kind IN ('service','package')),
  item_id      uuid NOT NULL,
  price_cents  integer NOT NULL CHECK (price_cents BETWEEN 0 AND 10000000),
  updated_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, item_kind, item_id)
);
CREATE INDEX client_prices_business_idx ON client_prices(business_id);
