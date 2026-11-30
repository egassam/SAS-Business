-- Background jobs (reminders, scheduled gift certificates, upkeep) run in one
-- place at a time, even when several copies of the app are running. A copy
-- takes the lease for a short time and renews it while it works; if it stops,
-- the lease runs out and another copy takes over. Works through connection
-- poolers (no session-level locks are held between requests).
CREATE TABLE job_leases (
  name        text PRIMARY KEY,
  holder      text NOT NULL,
  expires_at  timestamptz NOT NULL
);
