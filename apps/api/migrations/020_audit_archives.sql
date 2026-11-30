-- Archived months of the activity log. A month older than the chosen age is
-- checked, written to an encrypted file (S3 when hosted), read back to confirm
-- it was stored, and only then removed from the database. Each archived month
-- is recorded here with the file's SHA-256, so the file can be checked later.
-- Archives must be kept at least 6 years (HIPAA documentation retention).
CREATE TABLE audit_archives (
  month        text PRIMARY KEY CHECK (month ~ '^\d{4}-\d{2}$'),
  event_count  integer NOT NULL CHECK (event_count >= 0),
  first_seq    bigint,
  last_seq     bigint,
  file_sha256  text NOT NULL,
  file_bytes   bigint NOT NULL,
  location     text NOT NULL,
  archived_at  timestamptz NOT NULL DEFAULT now()
);

-- For each chain with events in an archived month, its last event in that month.
-- The checker starts each chain from the newest of these, so the events still in
-- the database keep checking out after older months are archived.
CREATE TABLE audit_archive_marks (
  month      text NOT NULL REFERENCES audit_archives(month),
  chain_key  text NOT NULL,
  last_seq   bigint NOT NULL,
  last_hash  text NOT NULL,
  PRIMARY KEY (month, chain_key)
);
CREATE INDEX audit_archive_marks_chain_idx ON audit_archive_marks(chain_key, last_seq DESC);

-- Archive records are never changed or removed.
CREATE TRIGGER audit_archives_no_change BEFORE UPDATE OR DELETE ON audit_archives
  FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();
CREATE TRIGGER audit_archive_marks_no_change BEFORE UPDATE OR DELETE ON audit_archive_marks
  FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();
