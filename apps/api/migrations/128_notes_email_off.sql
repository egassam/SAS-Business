-- The evening "notes to finish" email can be turned off (owner, 2026-12-21, after it was reported as spam:
-- "This definitely needs to be fixed"). Each person chooses for each business. The email carries a private
-- link (and a List-Unsubscribe header for mail apps' own Unsubscribe button) that turns it off without signing
-- in: the token is kept encrypted (to put in each email) and as a SHA-256 (to find it).
ALTER TABLE memberships
  ADD COLUMN notes_email boolean NOT NULL DEFAULT true,
  ADD COLUMN notes_email_token_enc text,
  ADD COLUMN notes_email_token_hash text UNIQUE;
