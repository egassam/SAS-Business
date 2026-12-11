-- Opening the door from a phone, through the business's own Kisi account (a smart lock).
-- The Kisi API key is encrypted. The door's place (the business's own address, as a
-- point on the map) and hours are not private. A member's location is checked and
-- never stored. Each opening keeps ids only.

ALTER TABLE businesses
  ADD COLUMN kisi_api_key_enc   text,
  ADD COLUMN kisi_lock_id       text CHECK (kisi_lock_id ~ '^[0-9A-Za-z_-]{1,40}$'),
  ADD COLUMN kisi_lock_name     text CHECK (char_length(kisi_lock_name) <= 120),
  ADD COLUMN door_lat           double precision CHECK (door_lat BETWEEN -90 AND 90),
  ADD COLUMN door_lng           double precision CHECK (door_lng BETWEEN -180 AND 180),
  ADD COLUMN door_radius_m      integer NOT NULL DEFAULT 46 CHECK (door_radius_m BETWEEN 15 AND 300),
  -- Seven days, Sunday first, each {open, close} in minutes or null (closed); null for 24/7.
  ADD COLUMN door_hours         jsonb,
  -- Members may open it from their own page (staff can whenever it is set up).
  ADD COLUMN door_members_on    boolean NOT NULL DEFAULT false;

CREATE TABLE door_opens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id    uuid REFERENCES member_accounts(id) ON DELETE SET NULL,
  member_id     uuid REFERENCES membership_members(id) ON DELETE SET NULL,
  -- Staff who opened it (from the check-in screen or a test), or null for a member's own phone.
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  how           text NOT NULL CHECK (how IN ('member','staff','test')),
  outcome       text NOT NULL CHECK (outcome IN ('opened','failed')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX door_opens_business_idx ON door_opens(business_id, created_at);
