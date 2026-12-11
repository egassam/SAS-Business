-- Group classes (owner, 2026-12-11): weekly repeating classes with an instructor from the team and a room,
-- a size limit, a waitlist, members booking from their page and drop-ins booking online, a cancel cutoff,
-- late-cancel and no-show rules, and the gym cancelling a single date.

-- How each plan treats classes: not included, included, or included with each class using a visit.
ALTER TABLE membership_plans ADD COLUMN classes text NOT NULL DEFAULT 'none' CHECK (classes IN ('none','free','visit'));

ALTER TABLE businesses
  -- Members can't cancel themselves within this many hours before class.
  ADD COLUMN class_cancel_hours   integer NOT NULL DEFAULT 2 CHECK (class_cancel_hours BETWEEN 0 AND 72),
  -- What a late cancel or no-show costs a member.
  ADD COLUMN class_late_action    text NOT NULL DEFAULT 'none' CHECK (class_late_action IN ('none','fee','visit')),
  ADD COLUMN class_late_fee_cents integer NOT NULL DEFAULT 0 CHECK (class_late_fee_cents BETWEEN 0 AND 100000),
  ADD COLUMN class_days_ahead     integer NOT NULL DEFAULT 14 CHECK (class_days_ahead BETWEEN 1 AND 90),
  -- The most classes a member can have booked at once (0: no limit).
  ADD COLUMN class_max_booked     integer NOT NULL DEFAULT 0 CHECK (class_max_booked BETWEEN 0 AND 50),
  -- The public class page where drop-ins book (and members are pointed to their own page).
  ADD COLUMN classes_online       boolean NOT NULL DEFAULT false,
  -- Member reports: days without a visit before a member counts as at risk.
  ADD COLUMN at_risk_days         integer NOT NULL DEFAULT 14 CHECK (at_risk_days BETWEEN 7 AND 90);

-- A class that repeats every week on its days. Names and descriptions are the business's own (no client data).
CREATE TABLE gym_classes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description        text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  instructor_user_id uuid NOT NULL REFERENCES users(id),
  room_id            uuid REFERENCES rooms(id) ON DELETE SET NULL,
  weekdays           smallint[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7),
  start_minute       integer NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  duration_minutes   integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 720),
  capacity           integer NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  dropin_cents       integer NOT NULL DEFAULT 0 CHECK (dropin_cents >= 0),
  starts_on          text NOT NULL CHECK (starts_on ~ '^\d{4}-\d{2}-\d{2}$'),
  ends_on            text CHECK (ends_on ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gym_classes_business ON gym_classes (business_id);
CREATE INDEX gym_classes_instructor ON gym_classes (instructor_user_id);
CREATE INDEX gym_classes_room ON gym_classes (room_id);

-- One date of a class, made when someone books it or it is changed: a substitute instructor, another room
-- or time, or cancelled by the gym. Null overrides mean "as the class".
CREATE TABLE class_sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  class_id           uuid NOT NULL REFERENCES gym_classes(id) ON DELETE CASCADE,
  class_date         text NOT NULL CHECK (class_date ~ '^\d{4}-\d{2}-\d{2}$'),
  instructor_user_id uuid REFERENCES users(id),
  room_id            uuid REFERENCES rooms(id) ON DELETE SET NULL,
  start_minute       integer CHECK (start_minute BETWEEN 0 AND 1439),
  cancelled_at       timestamptz,
  cancelled_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (class_id, class_date)
);
CREATE INDEX class_sessions_business ON class_sessions (business_id, class_date);

-- A person's place in a class (or on its waitlist). Drop-ins who book online pay by card (Stripe ids only)
-- and get a private link (token encrypted, found by keyed hash) to see or cancel their booking.
CREATE TABLE class_bookings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  session_id        uuid NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  client_id         uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  account_id        uuid REFERENCES member_accounts(id) ON DELETE SET NULL,
  member_id         uuid REFERENCES membership_members(id) ON DELETE SET NULL,
  kind              text NOT NULL CHECK (kind IN ('member','dropin')),
  status            text NOT NULL CHECK (status IN ('paying','booked','waitlist','cancelled','late_cancel','attended','no_show','gym_cancelled','failed')),
  -- Whether attending (or a late cancel / no-show set to use a visit) counts as one of the plan's visits.
  uses_visit        boolean NOT NULL DEFAULT false,
  price_cents       integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  -- How a drop-in pays: online by card, or at the desk.
  pay               text NOT NULL DEFAULT 'none' CHECK (pay IN ('none','card','desk')),
  payment_intent_id text,
  fee_bps           integer NOT NULL DEFAULT 0,
  fee_cents         integer NOT NULL DEFAULT 0,
  sale_id           uuid REFERENCES sales(id) ON DELETE SET NULL,
  refunded_at       timestamptz,
  link_token_enc    text,
  link_token_lookup text,
  -- A visit counted for it (attended, or a late cancel / no-show that uses a visit).
  checkin_id        uuid REFERENCES membership_checkins(id) ON DELETE SET NULL,
  -- A late-cancel or no-show fee added to the membership.
  charge_id         uuid REFERENCES membership_charges(id) ON DELETE SET NULL,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  changed_at        timestamptz,
  changed_by        uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX class_bookings_one ON class_bookings (session_id, client_id) WHERE status IN ('paying','booked','waitlist','attended');
CREATE INDEX class_bookings_session ON class_bookings (session_id, status, created_at);
CREATE INDEX class_bookings_client ON class_bookings (client_id);
CREATE INDEX class_bookings_account ON class_bookings (account_id);
CREATE UNIQUE INDEX class_bookings_link ON class_bookings (link_token_lookup) WHERE link_token_lookup IS NOT NULL;

ALTER TABLE membership_checkins ADD COLUMN class_booking_id uuid REFERENCES class_bookings(id) ON DELETE SET NULL;

ALTER TABLE membership_charges DROP CONSTRAINT membership_charges_kind_check;
ALTER TABLE membership_charges ADD CONSTRAINT membership_charges_kind_check CHECK (kind IN ('period','signup','early_cancel','class_fee'));

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','booking_refused','waitlist_offer','waitlist_joined','membership_welcome','membership_receipt','membership_failed','membership_renewal','membership_freeze','class_booked','class_spot','class_cancelled'));
