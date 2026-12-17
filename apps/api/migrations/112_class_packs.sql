-- Group class extras (owner, 2026-12-17): class packs and class reminder emails.
--
-- Class packs: the owner makes pack types (number of classes, price, optional days until they expire). A pack is
-- bought online by card on the class page or sold at the desk, and is for one person. The purchase email has a
-- private link to the pack's page, which books any class from the pack. A late cancel or no-show uses a class;
-- cancelling before the cutoff gives it back. The owner or an admin refunds the unused classes at their share of
-- the price, which closes the pack. Emails go out when 1 class is left and 7 days before the pack expires.
--
-- Reminders: everyone booked (members, drop-ins, pack holders) is emailed the owner's hours before class (0: off).

ALTER TABLE businesses ADD COLUMN class_reminder_hours integer NOT NULL DEFAULT 24 CHECK (class_reminder_hours BETWEEN 0 AND 168);

-- The packs the owner sells. Names are the business's own (no client data).
CREATE TABLE class_pack_types (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  classes     integer NOT NULL CHECK (classes BETWEEN 1 AND 200),
  price_cents integer NOT NULL CHECK (price_cents BETWEEN 0 AND 10000000),
  -- Days from purchase until the pack expires (null: never).
  valid_days  integer CHECK (valid_days BETWEEN 1 AND 3650),
  -- Sold on the public class page (when the business takes cards).
  online      boolean NOT NULL DEFAULT true,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX class_pack_types_business ON class_pack_types (business_id);

-- One person's pack. Name, classes and price are copied from the type when bought. Paid online by card
-- (Stripe ids only) or at the desk. The private link's token is encrypted and found by keyed hash.
CREATE TABLE class_packs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  type_id           uuid REFERENCES class_pack_types(id) ON DELETE SET NULL,
  client_id         uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name              text NOT NULL,
  classes           integer NOT NULL CHECK (classes BETWEEN 1 AND 200),
  price_cents       integer NOT NULL CHECK (price_cents >= 0),
  fee_bps           integer NOT NULL DEFAULT 0,
  fee_cents         integer NOT NULL DEFAULT 0,
  bought_on         text NOT NULL CHECK (bought_on ~ '^\d{4}-\d{2}-\d{2}$'),
  -- Last day classes can be taken (null: never expires).
  expires_on        text CHECK (expires_on ~ '^\d{4}-\d{2}-\d{2}$'),
  status            text NOT NULL CHECK (status IN ('paying','active','closed','failed')),
  pay               text NOT NULL CHECK (pay IN ('card','desk')),
  payment_intent_id text,
  sale_id           uuid REFERENCES sales(id) ON DELETE SET NULL,
  -- Closing: unused classes refunded (with the money handed back), or kept when the pack expired.
  refunded_classes  integer NOT NULL DEFAULT 0,
  refund_cents      integer NOT NULL DEFAULT 0,
  kept_classes      integer NOT NULL DEFAULT 0,
  kept_sale_id      uuid REFERENCES sales(id) ON DELETE SET NULL,
  closed_on         text,
  link_token_enc    text,
  link_token_lookup text,
  low_emailed_at    timestamptz,
  expiry_emailed_at timestamptz,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX class_packs_business ON class_packs (business_id, status);
CREATE INDEX class_packs_client ON class_packs (client_id);
CREATE UNIQUE INDEX class_packs_link ON class_packs (link_token_lookup) WHERE link_token_lookup IS NOT NULL;

ALTER TABLE class_bookings
  -- Booked from a pack: each class used is a sale on the class's date paid from the pack (use_sale_id).
  ADD COLUMN pack_id      uuid REFERENCES class_packs(id) ON DELETE SET NULL,
  ADD COLUMN use_sale_id  uuid REFERENCES sales(id) ON DELETE SET NULL,
  -- Staff waived a late cancel or no-show: the class goes back to the pack.
  ADD COLUMN pack_waived  boolean NOT NULL DEFAULT false,
  ADD COLUMN reminded_at  timestamptz;
ALTER TABLE class_bookings DROP CONSTRAINT class_bookings_pay_check;
ALTER TABLE class_bookings ADD CONSTRAINT class_bookings_pay_check CHECK (pay IN ('none','card','desk','pack'));
CREATE INDEX class_bookings_pack ON class_bookings (pack_id) WHERE pack_id IS NOT NULL;
CREATE INDEX class_bookings_remind ON class_bookings (status) WHERE status = 'booked' AND reminded_at IS NULL;

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','booking_refused','waitlist_offer','waitlist_joined','membership_welcome','membership_receipt','membership_failed','membership_renewal','membership_freeze','class_booked','class_spot','class_cancelled','portal_invite','class_reminder','class_pack','class_pack_low','class_pack_expiring'));
