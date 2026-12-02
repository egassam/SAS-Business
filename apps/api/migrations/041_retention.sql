-- Customer retention: "Skip for now" (until a date) and "Don't suggest" on the
-- bring-back list. No health information; the client's identity stays encrypted.
ALTER TABLE clients
  ADD COLUMN retention_snooze_until text CHECK (retention_snooze_until ~ '^\d{4}-\d{2}-\d{2}$'),
  ADD COLUMN retention_off boolean NOT NULL DEFAULT false;
