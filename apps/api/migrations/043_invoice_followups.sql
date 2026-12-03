-- Invoice follow-ups: repeating invoices, overdue reminders.

-- Where the invoice was emailed (encrypted), so reminders go to the same address.
-- reminders_off stops automatic reminders for one invoice.
ALTER TABLE invoices
  ADD COLUMN email_to_enc text,
  ADD COLUMN reminders_off boolean NOT NULL DEFAULT false;

-- Automatic reminders, in days past due (for example {3,14}). Empty means off.
ALTER TABLE businesses
  ADD COLUMN invoice_reminder_days integer[] NOT NULL DEFAULT '{}'
    CHECK (array_length(invoice_reminder_days, 1) IS NULL OR array_length(invoice_reminder_days, 1) <= 4);

-- A repeating invoice: a copy of the source invoice is made on next_date, then every
-- week, 2 weeks or month. mode 'draft' leaves it for the owner to check and send;
-- 'email' numbers it and emails it to email_to_enc.
CREATE TABLE invoice_schedules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  invoice_id    uuid NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE CASCADE,
  every         text NOT NULL CHECK (every IN ('week','2weeks','month')),
  anchor_day    integer NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
  next_date     text NOT NULL CHECK (next_date ~ '^\d{4}-\d{2}-\d{2}$'),
  mode          text NOT NULL CHECK (mode IN ('draft','email')),
  email_to_enc  text,
  active        boolean NOT NULL DEFAULT true,
  last_error    text,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (mode = 'draft' OR email_to_enc IS NOT NULL)
);
CREATE INDEX invoice_schedules_due_idx ON invoice_schedules(next_date) WHERE active;

-- Invoices made by a schedule: one per date, so a retry never makes two.
ALTER TABLE invoices ADD COLUMN schedule_id uuid REFERENCES invoice_schedules(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX invoices_schedule_date_idx ON invoices(schedule_id, invoice_date) WHERE schedule_id IS NOT NULL;

-- Reminder emails: each automatic step (days past due) once per invoice.
ALTER TABLE email_log ADD COLUMN reminder_step integer;
ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder'));
CREATE UNIQUE INDEX email_log_invoice_step_idx ON email_log(invoice_id, reminder_step) WHERE kind = 'invoice_reminder' AND reminder_step IS NOT NULL;
