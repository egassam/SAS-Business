-- Calendar sync (owner, 2026-12-10), both ways through calendar addresses.

-- Out: private addresses that Google, Apple and Outlook calendars subscribe to. Only the token's SHA-256 is
-- kept. 'mine': the person's own appointments; 'business': everyone's (owner and front desk). Events say
-- only "Appointment" unless the owner confirmed a BAA covers their calendar (initials or full names).
CREATE TABLE calendar_feeds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('mine', 'business')),
  detail text NOT NULL DEFAULT 'none' CHECK (detail IN ('none', 'initials', 'full')),
  baa_confirmed_at timestamptz,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz,
  revoked_at timestamptz,
  CHECK (detail = 'none' OR baa_confirmed_at IS NOT NULL)
);
CREATE UNIQUE INDEX calendar_feeds_one_live ON calendar_feeds (business_id, user_id, scope) WHERE revoked_at IS NULL;

-- In: the secret address of a person's own calendar (encrypted: anyone with it can read that calendar).
CREATE TABLE calendar_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url_enc text NOT NULL,
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  ok_at timestamptz,
  -- A plain reason only (never the address or the calendar's contents).
  error text,
  busy_count integer NOT NULL DEFAULT 0
);
CREATE INDEX calendar_links_user ON calendar_links (business_id, user_id);

-- Busy times read from those calendars (titles are the person's own, encrypted; only they see them).
CREATE TABLE calendar_busy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  link_id uuid NOT NULL REFERENCES calendar_links(id) ON DELETE CASCADE,
  start_date text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  start_minute integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 720),
  title_enc text NOT NULL
);
CREATE INDEX calendar_busy_lookup ON calendar_busy (business_id, user_id, start_date);
