-- Replace QuickBooks, part 5 (owner's answers 2026-12-16): fixed assets with depreciation posted every month,
-- selling or throwing them out, and loans with each payment split into interest and principal.

CREATE TABLE fixed_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- What it is and a note: encrypted.
  name_enc text NOT NULL,
  note_enc text,
  category text NOT NULL CHECK (category IN ('equipment', 'furniture', 'computers', 'vehicles', 'buildings')),
  in_service_date text NOT NULL CHECK (in_service_date ~ '^\d{4}-\d{2}-\d{2}$'),
  cost_cents bigint NOT NULL CHECK (cost_cents > 0 AND cost_cents <= 100000000000),
  salvage_cents bigint NOT NULL DEFAULT 0 CHECK (salvage_cents >= 0),
  method text NOT NULL CHECK (method IN ('straight_line', 'macrs', 'section_179', 'bonus')),
  life_months int NOT NULL DEFAULT 60 CHECK (life_months BETWEEN 1 AND 600),
  macrs_class text NOT NULL DEFAULT '7' CHECK (macrs_class IN ('3', '5', '7', '10', '15', '20', '27.5', '39')),
  bonus_bps int NOT NULL DEFAULT 10000 CHECK (bonus_bps BETWEEN 0 AND 10000),
  -- The account it was paid from (a bank account, cash, a card or Loans); null: already in the opening balances.
  paid_account_id uuid REFERENCES ledger_accounts(id),
  disposed_date text CHECK (disposed_date ~ '^\d{4}-\d{2}-\d{2}$'),
  disposal_proceeds_cents bigint NOT NULL DEFAULT 0 CHECK (disposal_proceeds_cents >= 0),
  disposal_account_id uuid REFERENCES ledger_accounts(id),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX fixed_assets_business ON fixed_assets (business_id) WHERE deleted_at IS NULL;

CREATE TABLE loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- The lender and what it's for: encrypted.
  name_enc text NOT NULL,
  start_date text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  principal_cents bigint NOT NULL CHECK (principal_cents > 0 AND principal_cents <= 100000000000),
  rate_bps int NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  term_months int NOT NULL CHECK (term_months BETWEEN 1 AND 600),
  first_payment_date text NOT NULL CHECK (first_payment_date ~ '^\d{4}-\d{2}-\d{2}$'),
  payment_cents bigint NOT NULL CHECK (payment_cents > 0),
  -- Where the money went (a bank account); null: it paid for an asset directly, or was already in the opening balances.
  received_account_id uuid REFERENCES ledger_accounts(id),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX loans_business ON loans (business_id) WHERE deleted_at IS NULL;

CREATE TABLE loan_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  loan_id uuid NOT NULL REFERENCES loans(id),
  pay_date text NOT NULL CHECK (pay_date ~ '^\d{4}-\d{2}-\d{2}$'),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  -- Extra payments go all to principal.
  extra boolean NOT NULL DEFAULT false,
  -- The split, worked out again whenever an earlier payment changes.
  interest_cents bigint NOT NULL DEFAULT 0,
  principal_cents bigint NOT NULL DEFAULT 0,
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX loan_payments_loan ON loan_payments (loan_id) WHERE deleted_at IS NULL;

-- A bank line sorted as a loan payment (the Bank screen).
ALTER TABLE bank_lines ADD COLUMN loan_payment_id uuid REFERENCES loan_payments(id);
ALTER TABLE bank_lines DROP CONSTRAINT bank_lines_sort_kind_check;
ALTER TABLE bank_lines ADD CONSTRAINT bank_lines_sort_kind_check CHECK (sort_kind IN ('expense', 'income', 'transfer', 'owner', 'bill', 'loan', 'ignore'));
