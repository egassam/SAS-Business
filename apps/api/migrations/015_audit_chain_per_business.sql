-- One hash chain per business (plus one "account" chain for events with no
-- business, such as sign-in), so businesses no longer wait in one line to write
-- their activity log. Events written before this change keep chain_key NULL and
-- are still checked as the original single chain. Rows are never changed: adding
-- a column does not fire the append-only row triggers.
ALTER TABLE audit_events ADD COLUMN chain_key text;
CREATE INDEX audit_chain_idx ON audit_events(chain_key, seq) WHERE chain_key IS NOT NULL;
