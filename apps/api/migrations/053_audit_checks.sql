-- The daily check of the activity log (HIPAA 164.312(b) and (c)(1)): every chain is
-- recomputed and the result kept here, so the app can show when it was last checked,
-- alert once when a chain stops checking out, and not check twice in a day.
-- Ids, counts and times only.
CREATE TABLE audit_check_runs (
  id              bigserial PRIMARY KEY,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  events_checked  bigint NOT NULL DEFAULT 0,
  chains_checked  integer NOT NULL DEFAULT 0,
  broken_chains   integer NOT NULL DEFAULT 0,
  -- Why the check could not run (an error name only), or NULL.
  error           text
);
CREATE INDEX audit_check_runs_started_idx ON audit_check_runs(started_at DESC);

-- Each chain's latest result ("b:<business id>", "account" or "legacy").
CREATE TABLE audit_chain_status (
  chain_key         text PRIMARY KEY,
  checked_at        timestamptz NOT NULL,
  ok                boolean NOT NULL,
  -- The first event that did not check out.
  first_broken_seq  bigint,
  -- When the problem was first found (kept while it lasts).
  broken_since      timestamptz,
  -- When the business's owners were emailed about it.
  alerted_at        timestamptz
);
