-- Payroll, the business's own state and local tax rates (owner, 2026-12-12: "Let's do a mix").
-- Federal income tax, Social Security and Medicare stay worked out by the app. A state income
-- rate replaces the app's calculation for that state (or makes payroll possible where the app
-- has none); other rates (city wage taxes, premiums) are added for everyone in the state or for
-- people picked on their payroll page. Business tax settings only: no employee or client data.
CREATE TABLE payroll_own_rates (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  state            char(2) NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('income','other')),
  label            text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  -- Parts per million of pay (1% = 10000), up to 20%.
  rate_ppm         integer NOT NULL CHECK (rate_ppm BETWEEN 0 AND 200000),
  -- Only this much pay a year is taxed; 0 is no limit.
  wage_base_cents  bigint NOT NULL DEFAULT 0 CHECK (wage_base_cents >= 0),
  everyone         boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_own_rates_business ON payroll_own_rates (business_id, state);
-- One income tax rate per state.
CREATE UNIQUE INDEX payroll_own_rates_income ON payroll_own_rates (business_id, state) WHERE kind = 'income';
