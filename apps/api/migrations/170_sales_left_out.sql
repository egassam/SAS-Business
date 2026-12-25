-- Sales that are already in the business's other books, like QuickBooks (owner, 2026-12-25: "The sales outside of
-- those would be duplicates"): left out of the books and money reports here. The receipt, the visit and the client's
-- history stay, and it can be put back.
ALTER TABLE sales ADD COLUMN left_out_at timestamptz, ADD COLUMN left_out_by uuid REFERENCES users(id) ON DELETE SET NULL;
