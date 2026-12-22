-- Workouts for gym members and trainers' clients (owner, 2026-12-22; docs/FITNESS_PLAN.md), part 1: exercises and
-- machines with QR codes, phones signed in once, logged sets, "This hurts" and broken machines.

-- The gym's own part of the workout address (/workout/<code>); set the first time it is turned on.
ALTER TABLE businesses ADD COLUMN workouts_on boolean NOT NULL DEFAULT false;
ALTER TABLE businesses ADD COLUMN workout_code text UNIQUE;

-- Shown in the menu only where memberships are, until turned on in Modules.
UPDATE businesses SET menu_off = array_append(menu_off, 'workouts') WHERE 'memberships' = ANY(menu_off) AND NOT 'workouts' = ANY(menu_off);

-- The business's exercises. Nothing here is about a person.
CREATE TABLE fitness_exercises (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- In the QR code: names the machine, never a person.
  code text NOT NULL,
  -- The starter list's key, so adding the list again adds only what's missing.
  starter_key text,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  equipment text NOT NULL DEFAULT '' CHECK (length(equipment) <= 80),
  measure text NOT NULL CHECK (measure IN ('weight_reps','reps','seconds','cardio')),
  areas text[] NOT NULL DEFAULT '{}',
  how_to text NOT NULL DEFAULT '' CHECK (length(how_to) <= 2000),
  video_url text CHECK (length(video_url) <= 500),
  photo bytea,
  photo_version integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, code)
);
CREATE UNIQUE INDEX fitness_exercises_starter ON fitness_exercises (business_id, starter_key) WHERE starter_key IS NOT NULL;

-- Swaps the business approved, offered when something hurts.
CREATE TABLE fitness_swaps (
  exercise_id uuid NOT NULL REFERENCES fitness_exercises(id) ON DELETE CASCADE,
  swap_id uuid NOT NULL REFERENCES fitness_exercises(id) ON DELETE CASCADE,
  position integer NOT NULL,
  PRIMARY KEY (exercise_id, swap_id),
  CHECK (exercise_id <> swap_id)
);

CREATE TABLE fitness_broken (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  exercise_id uuid NOT NULL REFERENCES fitness_exercises(id) ON DELETE CASCADE,
  -- What the member typed (encrypted: people write anything).
  note_enc text,
  created_at timestamptz NOT NULL DEFAULT now(),
  fixed_at timestamptz,
  fixed_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX fitness_broken_open ON fitness_broken (business_id) WHERE fixed_at IS NULL;

-- Codes emailed to sign a phone in, and the phones signed in. Only keyed hashes are kept.
CREATE TABLE fitness_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email_hash text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_codes_email ON fitness_codes (business_id, email_hash, created_at DESC);
CREATE TABLE fitness_phones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email_hash text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_phones_email ON fitness_phones (business_id, email_hash);

-- A client's trainers. A trainer (with the owner) sees the client's workouts; having one also lets the client use workouts.
CREATE TABLE fitness_trainers (
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, user_id)
);
CREATE INDEX fitness_trainers_user ON fitness_trainers (business_id, user_id);

-- One logged set. The id comes from the phone, so a set sent twice (bad signal) is kept once. The numbers are encrypted.
CREATE TABLE fitness_sets (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  exercise_id uuid NOT NULL REFERENCES fitness_exercises(id) ON DELETE CASCADE,
  done_at timestamptz NOT NULL,
  -- The day in the business's time zone.
  day date NOT NULL,
  set_enc text NOT NULL,
  -- The trainer who logged it, when it wasn't the person.
  logged_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_sets_person ON fitness_sets (client_id, exercise_id, day DESC);
CREATE INDEX fitness_sets_business ON fitness_sets (business_id, day);

-- "This hurts": where, and what they wrote, encrypted.
CREATE TABLE fitness_hurts (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  exercise_id uuid NOT NULL REFERENCES fitness_exercises(id) ON DELETE CASCADE,
  detail_enc text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz,
  seen_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX fitness_hurts_open ON fitness_hurts (business_id) WHERE seen_at IS NULL;
