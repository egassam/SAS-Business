-- Replace QuickBooks, part 2 (owner's answers 2026-12-16): owners and their shares, owner money in and out,
-- and each account's tax line (null: the app's choice for the business's return).
CREATE TABLE business_owners (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  idx int NOT NULL CHECK (idx BETWEEN 0 AND 49),
  name_enc text NOT NULL,
  share_bps int NOT NULL CHECK (share_bps BETWEEN 0 AND 10000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, idx)
);

CREATE TABLE owner_money (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  owner_idx int NOT NULL DEFAULT 0,
  kind text NOT NULL CHECK (kind IN ('in', 'out')),
  money_date text NOT NULL CHECK (money_date ~ '^\d{4}-\d{2}-\d{2}$'),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000000),
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  memo_enc text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX owner_money_business_date ON owner_money (business_id, money_date) WHERE deleted_at IS NULL;

ALTER TABLE ledger_accounts ADD COLUMN tax_line text CHECK (char_length(tax_line) <= 10);
