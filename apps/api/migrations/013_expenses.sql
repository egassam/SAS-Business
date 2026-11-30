-- Expenses (money out). Vendor and note are free text, so they are encrypted
-- in case someone writes a client's name or health detail there.
CREATE TABLE expenses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  expense_date  text NOT NULL CHECK (expense_date ~ '^\d{4}-\d{2}-\d{2}$'),
  category      text NOT NULL,
  amount_cents  integer NOT NULL CHECK (amount_cents > 0),
  method        text NOT NULL CHECK (method IN ('card','bank','cash','check','venmo','cashapp','other')),
  vendor_enc    text,
  note_enc      text,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE INDEX expenses_business_date_idx ON expenses(business_id, expense_date) WHERE deleted_at IS NULL;
