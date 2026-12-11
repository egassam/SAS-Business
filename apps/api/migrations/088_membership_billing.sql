-- Memberships part 2 (owner, 2026-12-11): automatic card billing through the business's Stripe account,
-- a public Join page, the member's own page (status, cards, update card, cancel, ask to freeze), and emails.

-- Plans the owner offers on the Join page.
ALTER TABLE membership_plans ADD COLUMN online boolean NOT NULL DEFAULT false;

-- The saved card (Stripe's ids only; card numbers stay at Stripe), what it is ("Visa ending 4242", encrypted),
-- and whether it is a credit card (for the surcharge). The member's own page: a private link token, kept
-- encrypted so staff can show it again as a QR code, with a keyed hash to find it.
ALTER TABLE member_accounts
  ADD COLUMN stripe_customer_id text,
  ADD COLUMN stripe_payment_method_id text,
  ADD COLUMN card_label_enc text,
  ADD COLUMN card_funding text,
  ADD COLUMN link_token_enc text,
  ADD COLUMN link_token_lookup text,
  ADD COLUMN source text NOT NULL DEFAULT 'desk' CHECK (source IN ('desk','online')),
  -- A freeze approved for later: it starts on freeze_from and ends on freeze_to.
  ADD COLUMN freeze_from date,
  ADD COLUMN freeze_to date,
  -- The yearly period start the renewal reminder was sent for.
  ADD COLUMN renewal_notice_for date,
  ADD CONSTRAINT member_accounts_card CHECK (payment = 'manual' OR stripe_payment_method_id IS NOT NULL);
CREATE UNIQUE INDEX member_accounts_link ON member_accounts (link_token_lookup) WHERE link_token_lookup IS NOT NULL;

-- Automatic charges: how many tries so far, and the day of the next one (after 1, 3 and 7 days).
ALTER TABLE membership_charges
  ADD COLUMN auto_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN next_try_on date;

-- One card payment of a membership's charges (from the member's page, a join, or the automatic charge).
CREATE TABLE membership_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid REFERENCES member_accounts(id) ON DELETE CASCADE,
  join_id uuid,
  kind text NOT NULL CHECK (kind IN ('page','join','auto','setup')),
  charge_ids uuid[] NOT NULL DEFAULT '{}',
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  tax_cents integer NOT NULL DEFAULT 0,
  fee_cents integer NOT NULL DEFAULT 0,
  fee_bps integer NOT NULL DEFAULT 0,
  payment_intent_id text,
  setup_intent_id text,
  status text NOT NULL DEFAULT 'paying' CHECK (status IN ('paying','paid','failed')),
  sale_id uuid REFERENCES sales(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX membership_payments_account ON membership_payments (account_id, created_at DESC);
CREATE INDEX membership_payments_waiting ON membership_payments (created_at) WHERE status = 'paying';

-- Someone joining online, until their card payment goes through (then the membership is made from it).
CREATE TABLE membership_joins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES membership_plans(id) ON DELETE CASCADE,
  -- Who joins and the others on it, what they signed and the waiver version (encrypted JSON).
  details_enc text NOT NULL,
  waiver_id uuid NOT NULL REFERENCES membership_waivers(id) ON DELETE RESTRICT,
  stripe_customer_id text,
  status text NOT NULL DEFAULT 'paying' CHECK (status IN ('paying','done','failed')),
  account_id uuid REFERENCES member_accounts(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A member asking to freeze from their page; staff approve or decline.
CREATE TABLE membership_freeze_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
  from_date date NOT NULL,
  until_date date NOT NULL CHECK (until_date > from_date),
  reason_enc text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX membership_freeze_requests_pending ON membership_freeze_requests (business_id) WHERE status = 'pending';

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','booking_refused','waitlist_offer','waitlist_joined','membership_welcome','membership_receipt','membership_failed','membership_renewal','membership_freeze'));
