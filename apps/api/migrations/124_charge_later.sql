-- Card, charge later (owner, 2026-12-20): when card payments are down, staff finish the sale with
-- "Card, charge later" and say why. The amount waits as money the client owes until it's paid by a
-- pay link (email or copied), at the next visit, or another way.

ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift','credit','card_online','later'));

CREATE TABLE later_charges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  sale_id         uuid NOT NULL UNIQUE REFERENCES sales(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  amount_cents    integer NOT NULL CHECK (amount_cents > 0),
  -- Why the card couldn't be charged: card service down, reader down, no internet, something else.
  reason          text NOT NULL CHECK (reason IN ('card_service','reader','internet','other')),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid')),
  -- How it was paid in the end (a pay link is 'card_online'), the surcharge paid on top, and when.
  paid_method     text CHECK (paid_method IN ('cash','check','venmo','cashapp','card_external','other','card_online')),
  fee_cents       integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  paid_date       text CHECK (paid_date ~ '^\d{4}-\d{2}-\d{2}$'),
  paid_at         timestamptz,
  paid_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  reference_enc   text,
  -- The pay link last made for it.
  card_request_id uuid REFERENCES card_requests(id) ON DELETE SET NULL,
  emailed_at      timestamptz,
  auto_emailed_at timestamptz,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (paid_method IS NOT NULL AND paid_date IS NOT NULL))
);
CREATE INDEX later_charges_open_idx ON later_charges(business_id, created_at) WHERE status = 'open';
CREATE INDEX later_charges_client_idx ON later_charges(client_id);

-- A pay link for a charge-later sale: paying it pays the charge.
ALTER TABLE card_requests ADD COLUMN later_charge_id uuid REFERENCES later_charges(id) ON DELETE CASCADE;
CREATE INDEX card_requests_later_idx ON card_requests(later_charge_id) WHERE later_charge_id IS NOT NULL;

-- The owner's morning email about cards still to charge, once a day.
ALTER TABLE businesses ADD COLUMN later_reminded_on date;
