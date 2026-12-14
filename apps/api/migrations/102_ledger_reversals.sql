-- A reversed automatic entry no longer blocks a new one for the same thing (an edited expense posts again).
DROP INDEX journal_entries_source;
CREATE UNIQUE INDEX journal_entries_source ON journal_entries (business_id, source, source_id, basis) WHERE source_id IS NOT NULL AND reversed_by IS NULL;
