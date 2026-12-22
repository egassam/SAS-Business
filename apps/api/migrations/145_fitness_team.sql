-- Workouts, part 4 (owner, 2026-12-22): the weekly check-in, notes between a client's trainers and the people who
-- treat them (only with the client's OK), and a message to someone who's slipping away.

-- One a week for each person; the answers are encrypted.
CREATE TABLE fitness_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  week date NOT NULL,
  answers_enc text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz,
  seen_by uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (client_id, week)
);
CREATE INDEX fitness_checkins_new ON fitness_checkins (business_id) WHERE seen_at IS NULL;

-- The client's OK. No row: no notes are shared. They can take it back any time, and the notes are then hidden.
CREATE TABLE fitness_notes_ok (
  client_id uuid PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  agreed_at timestamptz NOT NULL DEFAULT now(),
  -- The team member who wrote down that the client agreed; empty when the client said so on their phone.
  recorded_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE fitness_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  note_enc text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_notes_person ON fitness_notes (client_id, created_at);

ALTER TABLE auto_email_log DROP CONSTRAINT auto_email_log_kind_check;
ALTER TABLE auto_email_log ADD CONSTRAINT auto_email_log_kind_check CHECK (kind IN ('miss_you', 'first_visit', 'birthday', 'review', 'trainer_message'));
