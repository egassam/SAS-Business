-- Waitlist that fills cancellations (owner, 2026-12-11). Clients join from the booking page when no time
-- fits, or staff add them. When a visit is cancelled or moved, everyone waiting who fits is emailed at once;
-- the first to tap the link books it.
ALTER TABLE businesses ADD COLUMN waitlist_enabled boolean NOT NULL DEFAULT false;
-- Openings are offered up to this many hours before they start (the owner chooses).
ALTER TABLE businesses ADD COLUMN waitlist_cutoff_hours integer NOT NULL DEFAULT 2 CHECK (waitlist_cutoff_hours BETWEEN 0 AND 72);

CREATE TABLE waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- Staff entries name a client record. Online entries keep what the person typed (encrypted) until
  -- they book, when they are matched to a client the same way as an online booking.
  client_id uuid REFERENCES clients(id) ON DELETE CASCADE,
  name_enc text,
  email_enc text,
  phone_enc text,
  service_id uuid NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  -- A provider they asked for, or NULL for anyone.
  staff_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  from_date date NOT NULL,
  to_date date NOT NULL,
  -- Any of morning, afternoon, evening; empty means any time.
  times text[] NOT NULL DEFAULT '{}',
  source text NOT NULL CHECK (source IN ('online','staff')),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','booked','removed')),
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CHECK (to_date >= from_date),
  CHECK (client_id IS NOT NULL OR (name_enc IS NOT NULL AND email_enc IS NOT NULL))
);
CREATE INDEX waitlist_entries_waiting ON waitlist_entries (business_id, from_date, to_date) WHERE status = 'waiting';
CREATE INDEX waitlist_entries_client ON waitlist_entries (client_id);

-- One emailed offer of one opening to one waiting person. Only the token's SHA-256 is kept.
CREATE TABLE waitlist_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  entry_id uuid NOT NULL REFERENCES waitlist_entries(id) ON DELETE CASCADE,
  staff_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visit_date date NOT NULL,
  start_minute integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_id, staff_user_id, visit_date, start_minute)
);
CREATE INDEX waitlist_offers_entry ON waitlist_offers (entry_id);

-- Emails: an opening offered to someone waiting, and "you're on the waitlist".
ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','booking_refused','waitlist_offer','waitlist_joined'));
