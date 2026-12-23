-- Videos in Workouts (owner, 2026-12-23): the business's own exercise clips, and form checks (a member films a set, the
-- trainer they picked writes back). The files are encrypted and kept outside the database (src/videos.ts), named by id only.

CREATE TABLE fitness_form_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  -- Who the member picked. Nobody else on the team sees it, the owner included.
  trainer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  exercise_id uuid REFERENCES fitness_exercises(id) ON DELETE SET NULL,
  note_enc text,
  -- Set once a video arrived; without one it never shows and is deleted a day later.
  sent_at timestamptz,
  reply_enc text,
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fitness_form_checks_client ON fitness_form_checks (client_id, created_at DESC);
CREATE INDEX fitness_form_checks_trainer ON fitness_form_checks (trainer_id) WHERE replied_at IS NULL;

CREATE TABLE fitness_videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  exercise_id uuid REFERENCES fitness_exercises(id) ON DELETE CASCADE,
  check_id uuid UNIQUE REFERENCES fitness_form_checks(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'processing' CHECK (state IN ('processing','ready','failed')),
  size_bytes bigint NOT NULL DEFAULT 0,
  -- The data key the stored file is encrypted with, so a key change finds the ones to do again.
  key_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(exercise_id, check_id) = 1)
);
CREATE INDEX fitness_videos_business ON fitness_videos (business_id);
CREATE INDEX fitness_videos_exercise ON fitness_videos (exercise_id, created_at DESC) WHERE exercise_id IS NOT NULL;

-- Files whose video is gone, however it went (deleted, under 18, a year after leaving, the business closed): a job
-- deletes them from storage. Random ids only.
CREATE TABLE video_trash (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION trash_video() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO video_trash (id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER fitness_videos_trash AFTER DELETE ON fitness_videos FOR EACH ROW EXECUTE FUNCTION trash_video();
