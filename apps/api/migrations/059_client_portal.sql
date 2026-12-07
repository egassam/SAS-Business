-- Client portal: a business's clients sign in with an emailed code to see their own
-- visits, forms, receipts and contact choices. Off until the owner turns it on; the
-- address is the booking page name (/portal/<booking_slug>).
ALTER TABLE businesses ADD COLUMN portal_enabled boolean NOT NULL DEFAULT false;

-- One-time sign-in codes. Only keyed hashes are kept: the email's lookup hash and the
-- code's hash (never the email address or the code itself).
CREATE TABLE portal_codes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email_hash   text NOT NULL,
  code_hash    text NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);
CREATE INDEX portal_codes_idx ON portal_codes(business_id, email_hash, created_at DESC);

-- Signed-in clients. The cookie holds a random token; only its SHA-256 is kept.
-- A session sees the clients of this business whose email matches email_hash.
CREATE TABLE portal_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email_hash    text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX portal_sessions_business_idx ON portal_sessions(business_id);

-- Forms links a client opens from the portal.
ALTER TABLE intake_requests DROP CONSTRAINT IF EXISTS intake_requests_source_check;
ALTER TABLE intake_requests ADD CONSTRAINT intake_requests_source_check CHECK (source IN ('staff','booking','reminder','portal'));
