-- Workouts, part 2 (owner, 2026-12-22): programs to reuse, and the one each person is on.

-- Encrypted whole: it's the business's own words, but a trainer may type a client's name into them.
CREATE TABLE fitness_programs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  starter_key text,
  program_enc text NOT NULL,
  -- Members may choose it for themselves.
  for_members boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_programs_business ON fitness_programs (business_id);
CREATE UNIQUE INDEX fitness_programs_starter ON fitness_programs (business_id, starter_key) WHERE starter_key IS NOT NULL;

-- A person's own copy, so changing the program later changes nothing for them. The newest one not ended is current.
CREATE TABLE fitness_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  program_enc text NOT NULL,
  -- The trainer who gave it; empty when they chose it themselves (chosen_self).
  given_by uuid REFERENCES users(id) ON DELETE SET NULL,
  chosen_self boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE INDEX fitness_plans_person ON fitness_plans (client_id) WHERE ended_at IS NULL;
