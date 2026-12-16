-- Replace QuickBooks, part 4 (owner's answers 2026-12-16): vendors with 1099 details, bills with lines and part
-- payments, repeating bills, bill files, due-date reminders, and a vendor on expenses.

CREATE TABLE vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name_enc text NOT NULL,
  email_enc text,
  phone_enc text,
  address_enc text,
  is_1099 boolean NOT NULL DEFAULT false,
  -- The vendor's tax ID (SSN or EIN), encrypted; the last four digits kept for showing.
  tin_enc text,
  tin_last4 text CHECK (tin_last4 ~ '^\d{4}$'),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX vendors_business ON vendors (business_id);

CREATE TABLE bill_repeats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  vendor_id uuid NOT NULL REFERENCES vendors(id),
  frequency text NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'yearly')),
  start_date text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  posted_through text CHECK (posted_through ~ '^\d{4}-\d{2}-\d{2}$'),
  due_days int NOT NULL DEFAULT 0 CHECK (due_days BETWEEN 0 AND 365),
  -- [{category, cents}] copied onto each bill.
  lines jsonb NOT NULL,
  memo_enc text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz
);
CREATE INDEX bill_repeats_business ON bill_repeats (business_id) WHERE stopped_at IS NULL;

CREATE TABLE bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  vendor_id uuid NOT NULL REFERENCES vendors(id),
  bill_date text NOT NULL CHECK (bill_date ~ '^\d{4}-\d{2}-\d{2}$'),
  due_date text NOT NULL CHECK (due_date ~ '^\d{4}-\d{2}-\d{2}$'),
  -- The vendor's own bill or invoice number, and a note: encrypted.
  number_enc text,
  memo_enc text,
  total_cents bigint NOT NULL CHECK (total_cents > 0 AND total_cents <= 10000000000),
  repeat_id uuid REFERENCES bill_repeats(id),
  reminded_soon_at timestamptz,
  reminded_late_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX bills_business_due ON bills (business_id, due_date) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX bills_repeat_once ON bills (repeat_id, bill_date) WHERE repeat_id IS NOT NULL;

CREATE TABLE bill_lines (
  bill_id uuid NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  position int NOT NULL,
  category text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  PRIMARY KEY (bill_id, position)
);

CREATE TABLE bill_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bill_id uuid NOT NULL REFERENCES bills(id),
  pay_date text NOT NULL CHECK (pay_date ~ '^\d{4}-\d{2}-\d{2}$'),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX bill_payments_bill ON bill_payments (bill_id) WHERE deleted_at IS NULL;
CREATE INDEX bill_payments_business_date ON bill_payments (business_id, pay_date) WHERE deleted_at IS NULL;

CREATE TABLE bill_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bill_id uuid NOT NULL REFERENCES bills(id),
  mime text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf')),
  size_bytes int NOT NULL CHECK (size_bytes > 0),
  file_enc bytea NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX bill_files_bill ON bill_files (bill_id) WHERE deleted_at IS NULL;

ALTER TABLE expenses ADD COLUMN vendor_id uuid REFERENCES vendors(id);
-- A bank line sorted as paying a bill (part 3's Bank screen).
ALTER TABLE bank_lines ADD COLUMN bill_payment_id uuid REFERENCES bill_payments(id);
ALTER TABLE bank_lines DROP CONSTRAINT bank_lines_sort_kind_check;
ALTER TABLE bank_lines ADD CONSTRAINT bank_lines_sort_kind_check CHECK (sort_kind IN ('expense', 'income', 'transfer', 'owner', 'bill', 'ignore'));
