-- Clients pay invoices by card through the business's own Stripe account (owner, 2026-12-08:
-- "I want them all"). Card numbers go straight to Stripe; the app keeps only Stripe's ids.

-- The business chooses whether invoice emails carry a "Pay by card" link (when Stripe is connected).
ALTER TABLE businesses ADD COLUMN invoice_card_payments boolean NOT NULL DEFAULT true;

-- Each invoice's private pay link: a random token, kept encrypted (to put it in emails again)
-- and as a keyed hash (to find the invoice from the link without decrypting every row).
ALTER TABLE invoices
  ADD COLUMN pay_token_enc    text,
  ADD COLUMN pay_token_lookup text UNIQUE;

-- A card payment is recorded as an invoice payment once Stripe says it succeeded.
ALTER TABLE invoice_payments DROP CONSTRAINT invoice_payments_method_check;
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_method_check
  CHECK (method IN ('check','bank','zelle','venmo','cashapp','cash','card_external','other','credit','card_online'));
ALTER TABLE invoice_payments
  ADD COLUMN payment_intent_id text UNIQUE,
  ADD COLUMN stripe_refund_id  text;

-- A card payment in progress: kept from the moment the client pays until it is recorded, so a
-- payment that needs the bank's check (3-D Secure) can finish afterwards, exactly once.
CREATE TABLE invoice_card_attempts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  invoice_id        uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  payment_intent_id text UNIQUE,
  amount_cents      integer NOT NULL CHECK (amount_cents > 0),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  payment_id        uuid REFERENCES invoice_payments(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz
);
CREATE INDEX invoice_card_attempts_pending_idx ON invoice_card_attempts(created_at) WHERE status = 'pending';
CREATE INDEX invoice_card_attempts_invoice_idx ON invoice_card_attempts(invoice_id);
