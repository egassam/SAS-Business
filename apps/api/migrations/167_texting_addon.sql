-- Texting as a paid add-on (owner, 2026-12-24): $25 once, $15 a month with 500 texts from the day the carriers
-- approve the business's own number; past 500 the business chose to pay for each text or to stop until next month.
CREATE TABLE texting_addons (
  business_id uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('unpaid','requested','submitted','needs_info','on','turned_down','canceled')),
  -- Who the number is registered to (TextingApplication), encrypted: names, address, contact, EIN.
  details_enc text,
  -- What No SAS Business asks or says about the application, encrypted.
  note_enc text,
  over_limit text NOT NULL DEFAULT 'stop' CHECK (over_limit IN ('pay','stop')),
  setup_session_id text,
  setup_payment_intent text,
  setup_paid_at timestamptz,
  setup_refunded_at timestamptz,
  requested_at timestamptz,
  submitted_at timestamptz,
  approved_at timestamptz,
  canceled_at timestamptz,
  -- The month (YYYY-MM) the owners were last told about, and how far along: 1 nearly used up, 2 all used.
  notice_month text,
  notice_level integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Extra texts already charged, one line a month.
CREATE TABLE texting_extra_bills (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  month text NOT NULL,
  texts integer NOT NULL,
  cents integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, month)
);
-- Long texts count as more than one.
ALTER TABLE text_log ADD COLUMN parts integer NOT NULL DEFAULT 1;
ALTER TABLE text_log DROP CONSTRAINT text_log_status_check;
ALTER TABLE text_log ADD CONSTRAINT text_log_status_check CHECK (status IN ('sending', 'sent', 'failed', 'opted_out', 'over_limit'));
-- A business that already has its number (BCS Wellness): with the carriers now. It's never billed.
INSERT INTO texting_addons (business_id, status, requested_at, submitted_at)
  SELECT id, 'submitted', now(), now() FROM businesses WHERE text_number_id IS NOT NULL;
