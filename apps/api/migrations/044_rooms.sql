-- Rooms: a visit uses one room, and a room holds one visit at a time.
-- Room names are the business's own labels ("Room 1", "Couples room"); no client data.
CREATE TABLE rooms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  position     integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rooms_name_idx ON rooms(business_id, lower(btrim(name)));
CREATE INDEX rooms_business_idx ON rooms(business_id, position);

-- Whether a service needs a room (a mobile visit or a phone call doesn't), and which
-- rooms it can use (empty: any room).
ALTER TABLE services
  ADD COLUMN uses_room boolean NOT NULL DEFAULT true,
  ADD COLUMN room_ids uuid[] NOT NULL DEFAULT '{}';

-- The room a visit (or every visit of a series) is in. Visits booked before the
-- business added rooms have none until someone chooses one.
ALTER TABLE appointments ADD COLUMN room_id uuid REFERENCES rooms(id);
CREATE INDEX appointments_room_idx ON appointments(business_id, room_id) WHERE cancelled_at IS NULL AND room_id IS NOT NULL;
