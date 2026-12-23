-- "View as client" in the practice business (owner, 2026-12-23): a client-side session for one fake client, started by
-- someone on the team with no emailed code. Counts only while the business is a practice business.
ALTER TABLE portal_sessions ADD COLUMN view_client_id uuid REFERENCES clients(id) ON DELETE CASCADE;
ALTER TABLE fitness_phones ADD COLUMN view_client_id uuid REFERENCES clients(id) ON DELETE CASCADE;
CREATE INDEX portal_sessions_view_client ON portal_sessions (view_client_id) WHERE view_client_id IS NOT NULL;
CREATE INDEX fitness_phones_view_client ON fitness_phones (view_client_id) WHERE view_client_id IS NOT NULL;
