-- Replace QuickBooks, part 3 (owner's answers 2026-12-16): bank and card statements, matching and sorting their
-- lines, rules, reconciliation, and Stripe payouts read from the business's own Stripe account.
-- A line's amount is signed from the account's side: plus is money into the account (a debit on it).

CREATE TABLE bank_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  line_count int NOT NULL DEFAULT 0,
  skipped int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bank_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- The words a description must contain (a vendor's name), encrypted.
  text_enc text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in', 'out', 'any')),
  action jsonb NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bank_rules_business ON bank_rules (business_id);

CREATE TABLE bank_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  statement_date text NOT NULL CHECK (statement_date ~ '^\d{4}-\d{2}-\d{2}$'),
  ending_cents bigint NOT NULL,
  cleared_cents bigint NOT NULL,
  books_cents bigint NOT NULL,
  -- For the report: ids and amounts only (entries in the books not yet on a statement).
  uncleared jsonb NOT NULL DEFAULT '[]',
  line_count int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  undone_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX bank_reconciliations_account ON bank_reconciliations (account_id, statement_date) WHERE undone_at IS NULL;

CREATE TABLE bank_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  import_id uuid REFERENCES bank_imports(id) ON DELETE SET NULL,
  line_date text NOT NULL CHECK (line_date ~ '^\d{4}-\d{2}-\d{2}$'),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0 AND abs(amount_cents) <= 10000000000),
  description_enc text NOT NULL,
  -- Keyed hash of the line (or the bank's own id), so the same line is never brought in twice.
  line_key text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'sorted', 'ignored')),
  -- matched: the entry already in the books. sorted: what the choice made (an expense, owner money, or an entry of its own).
  entry_id uuid REFERENCES journal_entries(id),
  sort_kind text CHECK (sort_kind IN ('expense', 'income', 'transfer', 'owner', 'ignore')),
  expense_id uuid REFERENCES expenses(id),
  owner_money_id uuid REFERENCES owner_money(id),
  rule_id uuid REFERENCES bank_rules(id) ON DELETE SET NULL,
  reconciliation_id uuid REFERENCES bank_reconciliations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, line_key)
);
CREATE INDEX bank_lines_account_date ON bank_lines (account_id, line_date);
CREATE INDEX bank_lines_open ON bank_lines (business_id) WHERE status = 'open';

-- Stripe payouts: money Stripe sent to the bank, less its fees on the card payments in it.
CREATE TABLE stripe_payouts (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  stripe_id text NOT NULL,
  arrival_date text NOT NULL CHECK (arrival_date ~ '^\d{4}-\d{2}-\d{2}$'),
  status text NOT NULL,
  amount_cents bigint NOT NULL,
  -- Stripe's fees on the payments in it that the books don't already have (software fees are kept apart).
  fee_cents bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, stripe_id)
);

ALTER TABLE ledger_settings ADD COLUMN payouts_read_at timestamptz;
ALTER TABLE ledger_settings ADD COLUMN payouts_error text;
ALTER TABLE ledger_settings ADD COLUMN payout_account_id uuid REFERENCES ledger_accounts(id);

-- An expense sorted from a bank or card line is paid from that account.
ALTER TABLE expenses ADD COLUMN ledger_account_id uuid REFERENCES ledger_accounts(id);
