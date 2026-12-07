-- Selling gift certificates online (owner, 2026-12-07: "I want to be able to sell gift
-- certificates online", "Set up with stripe"). Card numbers go straight to Stripe; the
-- app keeps only Stripe's payment id.

-- The business's own Stripe account. The secret key is encrypted and never sent back.
ALTER TABLE businesses
  ADD COLUMN stripe_publishable_key text CHECK (stripe_publishable_key ~ '^pk_(live|test)_[A-Za-z0-9]+$'),
  ADD COLUMN stripe_secret_enc      text,
  ADD COLUMN online_gifts_enabled   boolean NOT NULL DEFAULT false,
  -- Set amounts to choose from, in cents (e.g. {5000,7500,10000}).
  ADD COLUMN online_gift_amounts    integer[] NOT NULL DEFAULT '{5000,7500,10000}',
  -- Any amount between these (both null: no "any amount" box).
  ADD COLUMN online_gift_min_cents  integer CHECK (online_gift_min_cents >= 500),
  ADD COLUMN online_gift_max_cents  integer CHECK (online_gift_max_cents <= 100000000),
  -- Offer a certificate for a service's price (bookable services with a price).
  ADD COLUMN online_gift_services   boolean NOT NULL DEFAULT true,
  -- Card fee the buyer pays, in hundredths of a percent; credit cards only (never debit or prepaid). At most 3%.
  ADD COLUMN card_fee_bps           integer NOT NULL DEFAULT 0 CHECK (card_fee_bps BETWEEN 0 AND 300),
  ADD CONSTRAINT online_gift_range CHECK (online_gift_min_cents IS NULL OR online_gift_max_cents IS NULL OR online_gift_min_cents <= online_gift_max_cents);

-- One online purchase: kept from the moment the buyer pays until the certificate exists,
-- so a payment that needs a bank check (3-D Secure) can finish afterwards, exactly once.
CREATE TABLE online_gift_orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  payment_intent_id  text UNIQUE,
  amount_cents       integer NOT NULL CHECK (amount_cents > 0),
  fee_cents          integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  -- Who it is for, from whom, the message, design and delivery: encrypted JSON.
  details_enc        text NOT NULL,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  sale_id            uuid REFERENCES sales(id),
  gift_id            uuid REFERENCES gift_certificates(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  paid_at            timestamptz
);
CREATE INDEX online_gift_orders_business_idx ON online_gift_orders(business_id, created_at);

ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift','credit','card_online'));
-- A refund of an online card payment is made in Stripe and recorded here.
ALTER TABLE sale_refunds DROP CONSTRAINT sale_refunds_method_check;
ALTER TABLE sale_refunds ADD CONSTRAINT sale_refunds_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift','credit','card_online'));
