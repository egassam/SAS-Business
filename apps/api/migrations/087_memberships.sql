-- Memberships (owner, 2026-12-11): plans the owner makes, members signed up at the desk with a waiver,
-- dues recorded by hand at checkout, freezing and cancelling, and a check-in screen. Automatic card
-- billing and joining online come next.

-- Whether members may cancel online themselves (staff always can), and how many days a payment can be
-- late before check-in stops letting the member in.
ALTER TABLE businesses ADD COLUMN members_cancel_online boolean NOT NULL DEFAULT false;
ALTER TABLE businesses ADD COLUMN member_grace_days integer NOT NULL DEFAULT 7 CHECK (member_grace_days BETWEEN 0 AND 60);

-- The membership agreement and waiver, one row per version (the newest is current). With none, the
-- generic wording is used, and saved as a version the first time someone signs it.
CREATE TABLE membership_waivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX membership_waivers_business ON membership_waivers (business_id, created_at DESC);

CREATE TABLE membership_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  access text NOT NULL CHECK (access IN ('unlimited','visits')),
  visits_per_month integer CHECK (visits_per_month BETWEEN 1 AND 100),
  period text NOT NULL CHECK (period IN ('month','year')),
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  -- Everything below is off (zero) until the owner turns it on.
  signup_fee_cents integer NOT NULL DEFAULT 0 CHECK (signup_fee_cents >= 0),
  min_term_months integer NOT NULL DEFAULT 0 CHECK (min_term_months BETWEEN 0 AND 36),
  early_cancel_fee_cents integer NOT NULL DEFAULT 0 CHECK (early_cancel_fee_cents >= 0),
  discount_percent integer NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  family text NOT NULL DEFAULT 'none' CHECK (family IN ('none','addon','flat')),
  addon_cents integer NOT NULL DEFAULT 0 CHECK (addon_cents >= 0),
  max_people integer NOT NULL DEFAULT 1 CHECK (max_people BETWEEN 1 AND 12),
  taxable boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (access = 'unlimited' OR visits_per_month IS NOT NULL)
);
CREATE INDEX membership_plans_business ON membership_plans (business_id);

-- One membership: the client who pays, the plan and the prices they signed up at (a later price change
-- does not change theirs), and what they agreed to.
CREATE TABLE member_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES membership_plans(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  payment text NOT NULL DEFAULT 'manual' CHECK (payment IN ('manual','card')),
  period text NOT NULL CHECK (period IN ('month','year')),
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  addon_cents integer NOT NULL DEFAULT 0 CHECK (addon_cents >= 0),
  early_cancel_fee_cents integer NOT NULL DEFAULT 0,
  taxable boolean NOT NULL DEFAULT false,
  start_date date NOT NULL,
  min_term_end date,
  -- The billing period after the last one charged (counted from start_date).
  periods_charged integer NOT NULL DEFAULT 0,
  -- A freeze stops billing and check-in; with frozen_until it ends on its own that day.
  frozen_at timestamptz,
  frozen_on date,
  frozen_until date,
  -- Billing restarts from this date after a freeze (periods are then counted from it).
  billing_anchor date NOT NULL,
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ends_on date,
  waiver_id uuid NOT NULL REFERENCES membership_waivers(id) ON DELETE RESTRICT,
  signed_name_enc text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX member_accounts_business ON member_accounts (business_id);
CREATE INDEX member_accounts_client ON member_accounts (client_id);

-- Each person a membership covers (the payer too), with their own check-in code (encrypted, with a keyed
-- hash to find it when scanned).
CREATE TABLE membership_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code_lookup text NOT NULL,
  code_enc text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX membership_members_code ON membership_members (business_id, code_lookup);
CREATE INDEX membership_members_account ON membership_members (account_id);
CREATE INDEX membership_members_client ON membership_members (client_id);

-- What a membership owes: each billing period, the sign-up fee and an early-cancel fee.
CREATE TABLE membership_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('period','signup','early_cancel')),
  period_start date,
  period_end date,
  due_date date NOT NULL,
  cents integer NOT NULL CHECK (cents >= 0),
  taxable boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'due' CHECK (status IN ('due','paid','waived')),
  sale_id uuid REFERENCES sales(id) ON DELETE SET NULL,
  closed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'period' OR (period_start IS NOT NULL AND period_end IS NOT NULL))
);
CREATE UNIQUE INDEX membership_charges_period ON membership_charges (account_id, period_start) WHERE kind = 'period';
CREATE INDEX membership_charges_due ON membership_charges (business_id, due_date) WHERE status = 'due';

CREATE TABLE membership_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES membership_members(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  visit_date date NOT NULL,
  -- Let in although the membership's status or visit count said no (staff chose to).
  overridden boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX membership_checkins_member ON membership_checkins (member_id, visit_date);
CREATE INDEX membership_checkins_business ON membership_checkins (business_id, visit_date);

-- Paying membership dues and fees at checkout.
ALTER TABLE sale_lines ADD COLUMN membership_charge_id uuid REFERENCES membership_charges(id) ON DELETE SET NULL;
ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_kind_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_kind_check CHECK (kind IN ('service','product','custom','package','gift','fee','membership','surcharge'));
