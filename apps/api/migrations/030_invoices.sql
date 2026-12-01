-- Invoices: bills to a client (a person or an organization), paid later.
-- Descriptions, the bill-to address, notes and payment references are encrypted
-- (they can name people or services). Amounts, dates and numbers are not.
-- Invoices are never deleted once numbered: a mistake is voided, and removed
-- payments are kept, marked removed, so the books can always be traced.

ALTER TABLE businesses
  ADD COLUMN invoice_next_number   integer NOT NULL DEFAULT 1 CHECK (invoice_next_number BETWEEN 1 AND 99999999),
  ADD COLUMN invoice_terms_days    integer NOT NULL DEFAULT 15 CHECK (invoice_terms_days IN (0,7,15,30,45,60)),
  ADD COLUMN invoice_from_enc      text,   -- the business's mailing address and details shown on invoices
  ADD COLUMN invoice_how_to_pay_enc text,  -- "Make checks payable to...", Zelle/Venmo handles, bank details
  ADD COLUMN invoice_footer_enc    text;   -- a thank-you line or policy at the bottom

CREATE TABLE invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES clients(id),
  state           text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','sent','void')),
  number          integer,                 -- given when first sent; drafts have none
  invoice_date    text NOT NULL CHECK (invoice_date ~ '^\d{4}-\d{2}-\d{2}$'),
  terms_days      integer NOT NULL CHECK (terms_days IN (0,7,15,30,45,60)),
  due_date        text NOT NULL CHECK (due_date ~ '^\d{4}-\d{2}-\d{2}$'),
  bill_to_enc     text,                    -- address or "attention" lines under the client's name
  note_enc        text,                    -- a message to the client on the invoice
  tax_rate_bps    integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 3000),
  subtotal_cents  integer NOT NULL CHECK (subtotal_cents >= 0),
  taxable_cents   integer NOT NULL CHECK (taxable_cents >= 0),
  tax_cents       integer NOT NULL CHECK (tax_cents >= 0),
  total_cents     integer NOT NULL CHECK (total_cents >= 0),
  sent_at         timestamptz,
  sent_by_email   boolean NOT NULL DEFAULT false,
  voided_at       timestamptz,
  voided_date     text CHECK (voided_date ~ '^\d{4}-\d{2}-\d{2}$'),
  copied_from     uuid REFERENCES invoices(id) ON DELETE SET NULL,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'draft') = (number IS NULL)),
  CHECK ((state = 'void') = (voided_at IS NOT NULL))
);
CREATE UNIQUE INDEX invoices_number_idx ON invoices(business_id, number) WHERE number IS NOT NULL;
CREATE INDEX invoices_business_idx ON invoices(business_id, invoice_date);
CREATE INDEX invoices_client_idx ON invoices(client_id);

CREATE TABLE invoice_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id          uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position            integer NOT NULL,
  description_enc     text NOT NULL,
  quantity_hundredths integer NOT NULL CHECK (quantity_hundredths BETWEEN 1 AND 1000000),
  unit_cents          integer NOT NULL CHECK (unit_cents BETWEEN 0 AND 100000000),
  amount_cents        integer NOT NULL CHECK (amount_cents >= 0),
  taxable             boolean NOT NULL DEFAULT false
);
CREATE INDEX invoice_lines_invoice_idx ON invoice_lines(invoice_id, position);

CREATE TABLE invoice_payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  paid_date      text NOT NULL CHECK (paid_date ~ '^\d{4}-\d{2}-\d{2}$'),
  method         text NOT NULL CHECK (method IN ('check','bank','zelle','venmo','cashapp','cash','card_external','other')),
  amount_cents   integer NOT NULL CHECK (amount_cents > 0),
  reference_enc  text,                    -- check number or transfer reference
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  removed_at     timestamptz              -- entered by mistake: kept for the record, left out of totals
);
CREATE INDEX invoice_payments_invoice_idx ON invoice_payments(invoice_id);
CREATE INDEX invoice_payments_business_idx ON invoice_payments(business_id, paid_date);

-- Invoices sent by email.
ALTER TABLE email_log ADD COLUMN invoice_id uuid REFERENCES invoices(id) ON DELETE SET NULL;
ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice'));
