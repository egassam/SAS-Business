-- Payroll, part 1b. Social Security numbers, names, addresses, W-4 answers and
-- tax account numbers are encrypted. Pay amounts are kept plain so totals and
-- reports can be added up; they hold no health information.

CREATE TABLE payroll_settings (
  business_id       uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  legal_name_enc    text,
  ein_enc           text,
  address_enc       text,
  pay_frequency     text NOT NULL DEFAULT 'biweekly' CHECK (pay_frequency IN ('weekly','biweekly','semimonthly','monthly')),
  deposit_schedule  text NOT NULL DEFAULT 'monthly' CHECK (deposit_schedule IN ('monthly','semiweekly')),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Each state the business pays people in: its accounts and its unemployment rate notice.
CREATE TABLE payroll_state_accounts (
  business_id               uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  state                     text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  withholding_account_enc   text,
  unemployment_account_enc  text,
  sui_rate_bps              integer NOT NULL DEFAULT 0 CHECK (sui_rate_bps BETWEEN 0 AND 2000),
  sui_wage_base_cents       integer NOT NULL DEFAULT 0 CHECK (sui_wage_base_cents >= 0),
  PRIMARY KEY (business_id, state)
);

CREATE TABLE payroll_people (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- When they also use the app (a team member), their visits and tips count toward their pay.
  user_id          uuid REFERENCES users(id),
  kind             text NOT NULL CHECK (kind IN ('employee','contractor')),
  name_enc         text NOT NULL,
  email_enc        text,
  address_enc      text,
  tin_enc          text,
  tin_last4_enc    text,
  work_state       text NOT NULL CHECK (work_state ~ '^[A-Z]{2}$'),
  hourly_cents     integer NOT NULL DEFAULT 0 CHECK (hourly_cents >= 0),
  salary_cents     integer NOT NULL DEFAULT 0 CHECK (salary_cents >= 0),
  per_service_cents integer NOT NULL DEFAULT 0 CHECK (per_service_cents >= 0),
  commission_bps   integer NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000),
  tips_through_payroll boolean NOT NULL DEFAULT true,
  w4_enc           text,
  hire_date        text CHECK (hire_date ~ '^\d{4}-\d{2}-\d{2}$'),
  end_date         text CHECK (end_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_people_business_idx ON payroll_people(business_id);
CREATE UNIQUE INDEX payroll_people_user_idx ON payroll_people(business_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE pay_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  period_start  text NOT NULL CHECK (period_start ~ '^\d{4}-\d{2}-\d{2}$'),
  period_end    text NOT NULL CHECK (period_end ~ '^\d{4}-\d{2}-\d{2}$'),
  pay_date      text NOT NULL CHECK (pay_date ~ '^\d{4}-\d{2}-\d{2}$'),
  frequency     text NOT NULL CHECK (frequency IN ('weekly','biweekly','semimonthly','monthly')),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','void')),
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  approved_by   uuid REFERENCES users(id),
  approved_at   timestamptz,
  voided_at     timestamptz,
  CHECK (period_end >= period_start)
);
CREATE INDEX pay_runs_business_idx ON pay_runs(business_id, pay_date);

CREATE TABLE pay_run_lines (
  pay_run_id        uuid NOT NULL REFERENCES pay_runs(id) ON DELETE CASCADE,
  person_id         uuid NOT NULL REFERENCES payroll_people(id),
  kind              text NOT NULL CHECK (kind IN ('employee','contractor')),
  work_state        text NOT NULL,
  hours             numeric(7,2) NOT NULL DEFAULT 0,
  overtime_hours    numeric(7,2) NOT NULL DEFAULT 0,
  services          integer NOT NULL DEFAULT 0,
  service_sales_cents integer NOT NULL DEFAULT 0,
  tips_cents        integer NOT NULL DEFAULT 0,
  bonus_cents       integer NOT NULL DEFAULT 0,
  -- The whole paycheck as worked out (earnings, each tax, net, employer taxes and wage bases).
  check_json        jsonb NOT NULL,
  gross_cents       integer NOT NULL,
  net_cents         integer NOT NULL,
  PRIMARY KEY (pay_run_id, person_id)
);

-- Expenses made by an approved pay run (removed again if it is voided).
ALTER TABLE expenses ADD COLUMN pay_run_id uuid REFERENCES pay_runs(id);
