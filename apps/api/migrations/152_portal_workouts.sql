-- Workouts in the client portal (owner, 2026-12-23): opened from the portal with no second code. A phone signed in this
-- way is signed in only as long as that portal session (30 minutes idle, 8 hours at most, or Sign out).
ALTER TABLE fitness_phones ADD COLUMN portal_session_id uuid REFERENCES portal_sessions(id) ON DELETE CASCADE;
CREATE INDEX fitness_phones_portal ON fitness_phones (portal_session_id) WHERE portal_session_id IS NOT NULL;

-- When the person opened a trainer's answer to their video, so the portal can say which ones are new. Older ones aren't new.
ALTER TABLE fitness_form_checks ADD COLUMN read_at timestamptz;
UPDATE fitness_form_checks SET read_at = replied_at WHERE replied_at IS NOT NULL;
