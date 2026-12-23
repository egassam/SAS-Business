-- Time a trainer sets aside each week to answer form-check videos (owner, 2026-12-23). It shows on the schedule, online
-- booking never offers it, and staff are warned before booking over it. Counts only while workouts are on.
CREATE TABLE staff_video_times (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_minute integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (start_minute + duration_minutes <= 1440)
);
CREATE INDEX staff_video_times_user ON staff_video_times (business_id, user_id);
