-- Opening balances replace what the app had in those accounts before the start date (owner, 2026-12-25), and saving
-- them again replaces them. What was typed is kept here (a zero counts: "it held nothing"), and the entries follow it.
CREATE TABLE opening_balances (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES ledger_accounts(id) ON DELETE CASCADE,
  -- As typed: what it held, or what's owed on it.
  cents bigint NOT NULL,
  PRIMARY KEY (business_id, account_id)
);
ALTER TABLE ledger_settings ADD COLUMN opening_date text CHECK (opening_date ~ '^\d{4}-\d{2}-\d{2}$');

-- A deposit from a card machine that isn't Stripe: money for card sales already rung up, less the machine's fees.
ALTER TABLE bank_lines DROP CONSTRAINT bank_lines_sort_kind_check;
ALTER TABLE bank_lines ADD CONSTRAINT bank_lines_sort_kind_check CHECK (sort_kind IN ('expense', 'income', 'transfer', 'owner', 'bill', 'loan', 'card_deposit', 'ignore'));
