-- Account credit: money a client has on account to spend later (they paid ahead, a
-- balance carried over from QuickBooks, or a refund kept as credit). A running list of
-- entries; the balance is their sum. Never edited or deleted: mistakes are corrected
-- with another entry. Credit is owed to the client (a liability) until it is used.
--   opening   (+) a balance carried over (for example from QuickBooks); no money now
--   received  (+) the client paid ahead (money in, by `method`)
--   used      (-) paid for a sale or an invoice
--   returned  (+) a refund put back on account, or an invoice payment taken off
--   paid_back (-) given back to the client as money (money out, by `method`)
--   adjusted  (+/-) a correction; no money
CREATE TABLE client_credit_entries (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id           uuid NOT NULL REFERENCES clients(id),
  entry_date          text NOT NULL CHECK (entry_date ~ '^\d{4}-\d{2}-\d{2}$'),
  kind                text NOT NULL CHECK (kind IN ('opening','received','used','returned','paid_back','adjusted')),
  amount_cents        integer NOT NULL CHECK (amount_cents <> 0),
  method              text CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','bank','zelle')),
  sale_id             uuid REFERENCES sales(id),
  invoice_payment_id  uuid REFERENCES invoice_payments(id),
  note_enc            text,
  created_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('opening','returned','received') AND amount_cents > 0) OR (kind IN ('used','paid_back') AND amount_cents < 0) OR kind = 'adjusted'),
  CHECK ((kind IN ('received','paid_back')) = (method IS NOT NULL))
);
CREATE INDEX client_credit_client_idx ON client_credit_entries(client_id, created_at);
CREATE INDEX client_credit_business_idx ON client_credit_entries(business_id, entry_date);

CREATE FUNCTION client_credit_block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'account credit entries are never changed or deleted; add a correction instead';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER client_credit_no_change BEFORE UPDATE OR DELETE ON client_credit_entries FOR EACH ROW EXECUTE FUNCTION client_credit_block_change();

-- Paying with account credit, at checkout and on invoices.
ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift','credit'));
ALTER TABLE sale_refunds DROP CONSTRAINT sale_refunds_method_check;
ALTER TABLE sale_refunds ADD CONSTRAINT sale_refunds_method_check CHECK (method IN ('cash','check','venmo','cashapp','card_external','other','package','gift','credit'));
ALTER TABLE invoice_payments DROP CONSTRAINT invoice_payments_method_check;
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_method_check CHECK (method IN ('check','bank','zelle','venmo','cashapp','cash','card_external','other','credit'));
