-- Two-step sign-in by email (owner, 2026-12-07): a 6-digit code is emailed each time
-- instead of read from an authenticator app. Only a keyed hash of each code is kept;
-- a code works once, for 10 minutes, and for at most 5 tries.
CREATE TABLE sign_in_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('login', 'confirm', 'enable')),
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX sign_in_codes_user ON sign_in_codes (user_id, purpose, created_at DESC);

-- Authenticator app secrets are no longer used. Accounts that had two-step sign-in on
-- keep it on and get emailed codes from now on.
UPDATE users SET mfa_secret_enc = NULL WHERE mfa_secret_enc IS NOT NULL;
