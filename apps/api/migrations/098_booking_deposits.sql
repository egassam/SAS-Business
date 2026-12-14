-- Deposits for online booking (owner, 2026-12-14, overnight batch c): per service, a dollar amount or a
-- percent of the price (blank = none). Paid by card (the business's Stripe) when booking online; refunded
-- when the visit is cancelled before the late-cancel window, kept for a late cancellation or a no-show,
-- and taken off the price at checkout.
ALTER TABLE services
  ADD COLUMN deposit_cents integer CHECK (deposit_cents IS NULL OR deposit_cents > 0),
  ADD COLUMN deposit_pct   integer CHECK (deposit_pct IS NULL OR deposit_pct BETWEEN 1 AND 100),
  ADD CONSTRAINT services_deposit_one CHECK (deposit_cents IS NULL OR deposit_pct IS NULL);

-- The deposit paid for one visit. The money is a sale of its own (a "deposit" line, owed to the client like a
-- package, plus any credit card surcharge), paid by card through Stripe.
--   pending  : the card is being charged (the bank may be checking); the time is held
--   held     : paid; waiting for the visit
--   used     : taken off the price at checkout (used_sale_id)
--   kept     : a late cancellation or no-show; income on kept_date
--   refunded : sent back to the card (cancelled in time, or by hand)
--   failed   : the card didn't go through; the booking was cancelled
CREATE TABLE booking_deposits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  appointment_id     uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  visit_date         text NOT NULL CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  client_id          uuid NOT NULL REFERENCES clients(id),
  amount_cents       integer NOT NULL CHECK (amount_cents > 0),
  fee_bps            integer NOT NULL DEFAULT 0,
  fee_cents          integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','held','used','kept','refunded','failed')),
  payment_intent_id  text,
  sale_id            uuid REFERENCES sales(id),
  used_sale_id       uuid REFERENCES sales(id),
  kept_date          text CHECK (kept_date ~ '^\d{4}-\d{2}-\d{2}$'),
  kept_kind          text CHECK (kept_kind IN ('no_show','late_cancel')),
  stripe_refund_id   text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  closed_at          timestamptz,
  CHECK ((status = 'kept') = (kept_date IS NOT NULL))
);
CREATE INDEX booking_deposits_visit_idx ON booking_deposits(appointment_id, visit_date);
CREATE INDEX booking_deposits_business_idx ON booking_deposits(business_id, status);
CREATE INDEX booking_deposits_client_idx ON booking_deposits(client_id);
-- At most one live deposit per visit.
CREATE UNIQUE INDEX booking_deposits_one_live ON booking_deposits(appointment_id, visit_date) WHERE status IN ('pending','held');

ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_kind_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_kind_check CHECK (kind IN ('service','product','custom','package','gift','fee','membership','surcharge','deposit'));
ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift','credit','card_online','deposit'));
ALTER TABLE sale_payments ADD COLUMN booking_deposit_id uuid REFERENCES booking_deposits(id);

-- What finishing the booking needs once the bank has checked the card (the typed name and email, encrypted);
-- cleared once the confirmation is sent.
ALTER TABLE booking_deposits ADD COLUMN booking_enc text;
