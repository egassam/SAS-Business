-- Replace QuickBooks, part 6 (owner's answers 2026-12-16): bringing a business over from QuickBooks Online.
-- Each import is one batch that can be undone in one step; what it added points back to it.

CREATE TABLE qb_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  -- The books start date: opening balances, unpaid invoices and unpaid bills are dated here.
  as_of text NOT NULL CHECK (as_of ~ '^\d{4}-\d{2}-\d{2}$'),
  -- Did this batch set the opening balances (the one "qb_opening" entry)?
  opening boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  undone_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX qb_imports_business ON qb_imports (business_id);

ALTER TABLE ledger_accounts ADD COLUMN qb_import_id uuid REFERENCES qb_imports(id);
ALTER TABLE vendors ADD COLUMN qb_import_id uuid REFERENCES qb_imports(id);
ALTER TABLE bills ADD COLUMN qb_import_id uuid REFERENCES qb_imports(id);
-- A bill brought over from QuickBooks: owed from the books start date, and not an expense here.
ALTER TABLE bills ADD COLUMN opening_date text CHECK (opening_date ~ '^\d{4}-\d{2}-\d{2}$');
ALTER TABLE invoices ADD COLUMN qb_import_id uuid REFERENCES qb_imports(id);
-- QuickBooks' own invoice number, so the same invoice isn't brought over twice (a number, not about the client).
ALTER TABLE invoices ADD COLUMN import_ref text CHECK (char_length(import_ref) <= 40);
-- Several unpaid QuickBooks invoices per client are allowed (each once); a balance from a balance report stays one per client.
DROP INDEX invoices_opening_client_idx;
CREATE UNIQUE INDEX invoices_opening_client_idx ON invoices(client_id) WHERE opening AND state <> 'void' AND import_ref IS NULL;
CREATE UNIQUE INDEX invoices_opening_ref_idx ON invoices(client_id, import_ref) WHERE opening AND state <> 'void' AND import_ref IS NOT NULL;
