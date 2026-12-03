-- Ads: made in the app, posted by the business or run as paid ads. Each ad's link
-- carries its own short code (?ad=...), so bookings it brings in are counted here,
-- without any tracking pixel or client data going to an ad platform.
CREATE TABLE ads (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name               text NOT NULL,
  goal               text NOT NULL CHECK (goal IN ('new-clients','fill-openings','gift-certificates','special','awareness')),
  code               text NOT NULL CHECK (code ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  design_id          uuid REFERENCES marketing_designs(id) ON DELETE SET NULL,
  landing            text NOT NULL DEFAULT 'booking' CHECK (landing IN ('booking','page')),
  -- The ad's words (Facebook/Instagram and Google), encrypted like everything people type.
  copy_enc           text NOT NULL,
  area               text NOT NULL DEFAULT '',
  radius_miles       integer CHECK (radius_miles BETWEEN 1 AND 100),
  daily_budget_cents integer NOT NULL DEFAULT 0 CHECK (daily_budget_cents >= 0),
  start_date         text CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  end_date           text CHECK (end_date ~ '^\d{4}-\d{2}-\d{2}$'),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','running','paused','ended')),
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, code)
);
CREATE INDEX ads_business_idx ON ads(business_id, updated_at DESC);

-- What was spent, and what the platform reported, typed in from its results page.
CREATE TABLE ad_spend (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  ad_id        uuid NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  spend_date   text NOT NULL CHECK (spend_date ~ '^\d{4}-\d{2}-\d{2}$'),
  place        text NOT NULL CHECK (place IN ('meta','google','other')),
  spend_cents  integer NOT NULL CHECK (spend_cents >= 0),
  impressions  integer NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks       integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  expense_id   uuid REFERENCES expenses(id),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ad_spend_ad_idx ON ad_spend(ad_id, spend_date);

-- Online bookings made through an ad's link. new_client: the booking added a new client.
CREATE TABLE ad_bookings (
  ad_id          uuid NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  new_client     boolean NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (appointment_id)
);
CREATE INDEX ad_bookings_ad_idx ON ad_bookings(ad_id);
