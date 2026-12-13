-- Client portal, part 2 (owner, 2026-12-13): clients pay what they owe by card, get
-- receipts, and change their email address.

-- Unpaid no-show and late-cancel charges paid by card from the portal (through the
-- business's own Stripe account). One attempt per payment; once Stripe says it
-- succeeded, a sale is recorded with the charges on it, exactly once.
CREATE TABLE portal_fee_payments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id          uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  outcome_ids        uuid[] NOT NULL,
  amount_cents       integer NOT NULL CHECK (amount_cents > 0),
  fee_cents          integer NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  fee_bps            integer NOT NULL DEFAULT 0,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  payment_intent_id  text UNIQUE,
  sale_id            uuid REFERENCES sales(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz
);
CREATE INDEX portal_fee_payments_client_idx ON portal_fee_payments(client_id, status);

-- A new email address waiting for its code. Only keyed hashes of the new address and
-- the code are used for matching; the address itself is kept encrypted until confirmed.
CREATE TABLE portal_email_changes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  session_id     uuid NOT NULL REFERENCES portal_sessions(id) ON DELETE CASCADE,
  new_email_enc  text NOT NULL,
  new_hash       text NOT NULL,
  code_hash      text NOT NULL,
  attempts       integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);
CREATE INDEX portal_email_changes_session_idx ON portal_email_changes(session_id, created_at DESC);
