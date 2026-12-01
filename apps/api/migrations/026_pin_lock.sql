-- PIN lock: after a period of inactivity, a signed-in session locks instead of
-- ending (when the person has set a PIN). A locked session shows and returns
-- nothing until the PIN is entered; 5 wrong PINs end it. It still ends for good
-- at its usual maximum age. The PIN is stored only as an Argon2id hash.
ALTER TABLE users ADD COLUMN pin_hash text;
ALTER TABLE sessions
  ADD COLUMN locked_at timestamptz,
  ADD COLUMN pin_failures integer NOT NULL DEFAULT 0;
