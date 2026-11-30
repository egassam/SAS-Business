-- Email: the business's own mailbox (SMTP) for reminders and confirmations.
ALTER TABLE businesses
  ADD COLUMN smtp_host          text,
  ADD COLUMN smtp_port          integer,
  ADD COLUMN smtp_secure        boolean NOT NULL DEFAULT true,
  ADD COLUMN smtp_user          text,
  ADD COLUMN smtp_pass_enc      text,
  ADD COLUMN email_from_name    text,
  ADD COLUMN email_from_address text,
  ADD COLUMN contact_phone      text,
  ADD COLUMN reminders_enabled  boolean NOT NULL DEFAULT false,
  ADD COLUMN reminder_hours     integer NOT NULL DEFAULT 24 CHECK (reminder_hours BETWEEN 1 AND 72);

ALTER TABLE clients ADD COLUMN email_reminders boolean NOT NULL DEFAULT true;

-- One row per email the app tried to send. For reminders, (appointment, date)
-- is unique, so a visit is never reminded twice.
CREATE TABLE email_log (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('reminder','confirmation','test')),
  client_id       uuid REFERENCES clients(id),
  appointment_id  uuid REFERENCES appointments(id),
  visit_date      text,
  status          text NOT NULL CHECK (status IN ('sending','sent','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE UNIQUE INDEX email_log_reminder_idx ON email_log(appointment_id, visit_date) WHERE kind = 'reminder';
CREATE INDEX email_log_business_idx ON email_log(business_id, created_at);
