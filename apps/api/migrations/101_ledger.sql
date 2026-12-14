-- General ledger, part 1 (Replace QuickBooks; docs/LEDGER_DESIGN.md). Amounts in cents; memos encrypted.
CREATE TABLE ledger_settings (
  business_id uuid PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  entity_type text NOT NULL DEFAULT 'sole_owner' CHECK (entity_type IN ('sole_owner','single_llc','partnership','s_corp','c_corp')),
  books_start text CHECK (books_start ~ '^\d{4}-\d{2}-\d{2}$'),
  closed_through text CHECK (closed_through ~ '^\d{4}-\d{2}-\d{2}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 10),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('asset','liability','equity','income','expense','other_income','other_expense')),
  contra boolean NOT NULL DEFAULT false,
  key text,
  owner_index int,
  hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, code),
  UNIQUE (business_id, key)
);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  entry_date text NOT NULL CHECK (entry_date ~ '^\d{4}-\d{2}-\d{2}$'),
  basis text NOT NULL CHECK (basis IN ('both','cash','accrual')),
  source text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 40),
  source_id text,
  memo_enc text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reversed_by uuid REFERENCES journal_entries(id) ON DELETE SET NULL
);
-- One automatic entry per thing recorded and basis, so posting twice (or a backfill rerun) does nothing.
CREATE UNIQUE INDEX journal_entries_source ON journal_entries (business_id, source, source_id, basis) WHERE source_id IS NOT NULL;
CREATE INDEX journal_entries_date ON journal_entries (business_id, entry_date);

CREATE TABLE journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  debit_cents bigint NOT NULL DEFAULT 0 CHECK (debit_cents >= 0),
  credit_cents bigint NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  CHECK ((debit_cents = 0) <> (credit_cents = 0))
);
CREATE INDEX journal_lines_entry ON journal_lines (entry_id);
CREATE INDEX journal_lines_account ON journal_lines (account_id);
