-- In-person card payments by QR code (owner, 2026-12-08: "QR code on screen"). At checkout the app
-- shows a QR code for an amount; the client scans it and pays on their own phone through the
-- business's Stripe account. Card numbers go straight to Stripe; the app keeps Stripe's ids only.
CREATE TABLE card_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  amount_cents      integer NOT NULL CHECK (amount_cents > 0),
  -- The private link in the QR code: encrypted (to show the code again) and as a keyed hash (to find it).
  token_enc         text NOT NULL,
  token_lookup      text NOT NULL UNIQUE,
  -- open: waiting for the client; paying: Stripe has it (maybe at the bank's check); paid; canceled; refunded.
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paying','paid','canceled','refunded')),
  payment_intent_id text UNIQUE,
  paying_since      timestamptz,
  paid_at           timestamptz,
  -- The sale it paid, once the checkout is completed (one sale per payment).
  sale_id           uuid REFERENCES sales(id),
  stripe_refund_id  text,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);
CREATE INDEX card_requests_business_idx ON card_requests(business_id, created_at);
CREATE INDEX card_requests_paying_idx ON card_requests(paying_since) WHERE status = 'paying';

ALTER TABLE sale_payments ADD COLUMN card_request_id uuid UNIQUE REFERENCES card_requests(id);

-- Card refunds of a sale go back through Stripe: the refund's id, to never send one twice.
ALTER TABLE sale_refunds ADD COLUMN stripe_refund_id text, ADD COLUMN card_request_id uuid REFERENCES card_requests(id);
