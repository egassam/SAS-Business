-- The books for records made before the ledger existed (Replace QuickBooks, part 1): a background job posts
-- them once per business, then a daily check compares the books with the reports (numbers only, no names).
ALTER TABLE ledger_settings ADD COLUMN backfilled_at timestamptz;
ALTER TABLE ledger_settings ADD COLUMN checked_on text CHECK (checked_on ~ '^\d{4}-\d{2}-\d{2}$');
ALTER TABLE ledger_settings ADD COLUMN check_ok boolean;
