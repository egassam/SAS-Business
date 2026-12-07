-- "Remember this device for 30 days" (owner, 2026-12-07): after a right emailed code,
-- that browser signs in with the password alone until the date below. Only a hash of
-- the browser's random token is kept. "Confirm it's you" still always asks for a code.
CREATE TABLE remembered_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  device_enc text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz
);
CREATE INDEX remembered_devices_user ON remembered_devices (user_id);
