-- New business types: studios, tutoring and music lessons, lash/brow/waxing (owner, 2026-12-24).
-- The individual kind picked at sign-up under its type ("Pilates studio"): picks the suggested services.
ALTER TABLE businesses ADD COLUMN kind_id text;

-- Levels or belts: the studio names its own; each student's level is set with the date it was reached.
CREATE TABLE levels (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  position     integer NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- Taken off the list: students who reached it keep it in their history.
  removed_at   timestamptz
);
CREATE UNIQUE INDEX levels_name ON levels (business_id, lower(name)) WHERE removed_at IS NULL;

CREATE TABLE client_levels (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id    uuid NOT NULL REFERENCES clients(id),
  level_id     uuid NOT NULL REFERENCES levels(id),
  reached_on   text NOT NULL CHECK (reached_on ~ '^\d{4}-\d{2}-\d{2}$'),
  set_by       uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_levels_client ON client_levels (client_id, reached_on DESC, created_at DESC);
CREATE INDEX client_levels_level ON client_levels (level_id);

-- A new part: off for businesses that don't have it yet (turned on in More, Modules).
UPDATE businesses SET menu_off = array_append(menu_off, 'levels') WHERE NOT 'levels' = ANY(menu_off);
