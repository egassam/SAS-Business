-- Monthly billing: a client billed once a month by invoice instead of at each visit.
-- Their visits are not checked out; at the start of each month a draft invoice lists
-- the past month's visits (one line each) for the business to review and send.
-- Only ids, dates and a yes/no are stored here: what a line says stays encrypted.

ALTER TABLE clients
  ADD COLUMN bill_monthly        boolean NOT NULL DEFAULT false,
  -- The first visit date billed this way (visits before it were handled at checkout).
  ADD COLUMN bill_monthly_since  text CHECK (bill_monthly_since ~ '^\d{4}-\d{2}-\d{2}$'),
  ADD CONSTRAINT clients_bill_monthly_check CHECK (NOT bill_monthly OR bill_monthly_since IS NOT NULL);

-- A line can stand for one visit, or for one no-show or late-cancel fee.
ALTER TABLE invoice_lines
  ADD COLUMN appointment_id    uuid REFERENCES appointments(id) ON DELETE SET NULL,
  ADD COLUMN visit_date        text CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  ADD COLUMN visit_outcome_id  uuid REFERENCES visit_outcomes(id) ON DELETE SET NULL,
  ADD CONSTRAINT invoice_lines_visit_check CHECK ((appointment_id IS NULL) = (visit_date IS NULL));
CREATE INDEX invoice_lines_visit_idx ON invoice_lines(appointment_id, visit_date) WHERE appointment_id IS NOT NULL;
CREATE INDEX invoice_lines_outcome_idx ON invoice_lines(visit_outcome_id) WHERE visit_outcome_id IS NOT NULL;

-- The month a monthly draft was made for (YYYY-MM), so the job makes it once.
ALTER TABLE invoices ADD COLUMN billing_month text CHECK (billing_month ~ '^\d{4}-\d{2}$');
CREATE UNIQUE INDEX invoices_billing_month_idx ON invoices(client_id, billing_month) WHERE billing_month IS NOT NULL;

-- A fee put on an invoice is collected there, not at checkout.
ALTER TABLE visit_outcomes DROP CONSTRAINT visit_outcomes_fee_status_check;
ALTER TABLE visit_outcomes ADD CONSTRAINT visit_outcomes_fee_status_check CHECK (fee_status IN ('none','owed','paid','waived','invoiced'));

-- The last month the background job looked at for this client (YYYY-MM), so it looks once.
ALTER TABLE clients ADD COLUMN bill_monthly_done text CHECK (bill_monthly_done ~ '^\d{4}-\d{2}$');
