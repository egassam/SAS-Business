-- Meta's data deletion requests (owner, 2026-12-17). When someone removes No SAS Business in their Facebook
-- settings, Meta sends their app-scoped Facebook id; the business connections that person made are deleted.
-- Who connected a Page on Facebook: encrypted, with a keyed hash to find it (redone on a data key change).
ALTER TABLE social_accounts ADD COLUMN fb_user_enc text;
ALTER TABLE social_accounts ADD COLUMN fb_user_lookup text;
CREATE INDEX social_accounts_fb_user_lookup ON social_accounts (fb_user_lookup) WHERE fb_user_lookup IS NOT NULL;

-- Each request Meta sends: only its confirmation code (as a SHA-256 hash; the code is random), when, and how many connections went.
-- No Facebook id or business is kept, so the record itself holds nothing about the person.
CREATE TABLE social_deletion_requests (
  code_hash     text PRIMARY KEY,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  removed       int NOT NULL DEFAULT 0
);
