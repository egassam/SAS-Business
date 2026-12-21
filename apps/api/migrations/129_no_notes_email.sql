-- No "notes to finish" email at all (owner, 2026-12-21: "I want to remove the reminder emails for notes on
-- clients. Just have a reminder in the app when it starts January 1"). The home screen card and the Notes to
-- finish page stay; the email, its on/off and its turn-off link are gone.
ALTER TABLE memberships
  DROP COLUMN notes_email,
  DROP COLUMN notes_email_token_enc,
  DROP COLUMN notes_email_token_hash,
  DROP COLUMN notes_reminded_on;
