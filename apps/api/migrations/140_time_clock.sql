-- Review idea 19: a time clock for hourly staff. Holds when someone worked, nothing about clients or health.
ALTER TABLE memberships ADD COLUMN time_clock boolean NOT NULL DEFAULT false;

CREATE TABLE time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  -- When someone corrected or added it: who, when, and what it said before (wage records have to stay honest).
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz,
  before_change jsonb,
  -- Taken out, but kept: wage records are kept at least 3 years.
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at > started_at)
);
CREATE INDEX time_entries_person_idx ON time_entries (business_id, user_id, started_at);
CREATE UNIQUE INDEX time_entries_one_open ON time_entries (business_id, user_id) WHERE ended_at IS NULL AND removed_at IS NULL;

CREATE TABLE time_breaks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  paid boolean NOT NULL,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX time_breaks_entry_idx ON time_breaks (entry_id);
CREATE UNIQUE INDEX time_breaks_one_open ON time_breaks (entry_id) WHERE ended_at IS NULL;
