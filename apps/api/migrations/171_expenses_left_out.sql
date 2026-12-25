-- Expenses that are already in the business's other books, like QuickBooks (owner, 2026-12-25: "Leave out the 2026
-- expenses too"): left out of the books and money reports here, like sales (170). The expense and its receipts stay.
ALTER TABLE expenses ADD COLUMN left_out_at timestamptz, ADD COLUMN left_out_by uuid REFERENCES users(id) ON DELETE SET NULL;
