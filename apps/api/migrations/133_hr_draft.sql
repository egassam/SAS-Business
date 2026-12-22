-- The new hire's page saves partway (problem (h), 2026-12-18): what they've filled in so far, encrypted, until they send
-- it. Never their Social Security number, tax ID or bank numbers, nor a signature: those are typed when sending.
ALTER TABLE hr_packets ADD COLUMN draft_enc text;
