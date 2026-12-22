-- Workouts, part 3 (owner, 2026-12-22): goals, body measurements, progress photos, under 18, and keeping a former
-- member's workouts for a year.

CREATE TABLE fitness_people (
  client_id uuid PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- Under 18: no body measurements and no progress photos.
  minor boolean NOT NULL DEFAULT false,
  -- When someone said they're 18 or older, asked before the first measurement or photo.
  adult_at timestamptz,
  -- The day they stopped being a member or a trainer's client; a year later their workouts are deleted.
  lapsed_on date,
  CHECK (NOT (minor AND adult_at IS NOT NULL))
);

CREATE TABLE fitness_measures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  day date NOT NULL,
  body_enc text NOT NULL,
  -- The trainer who added it; empty when it was the person.
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_measures_person ON fitness_measures (client_id, day);

CREATE TABLE fitness_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  goal_enc text NOT NULL,
  reached_on date,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_goals_person ON fitness_goals (client_id);

-- Private photos, encrypted. Seen by the person, and by the trainers or owner they chose (fitness_photo_viewers).
CREATE TABLE fitness_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  day date NOT NULL,
  mime text NOT NULL DEFAULT 'image/jpeg' CHECK (mime = 'image/jpeg'),
  size_bytes integer NOT NULL,
  file_enc bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_photos_person ON fitness_photos (client_id, day);
CREATE TABLE fitness_photo_viewers (
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, user_id)
);
