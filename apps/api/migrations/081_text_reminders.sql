-- Text message reminders (owner, 2026-12-10): one shared toll-free number for the app; each text starts with the
-- business's name. Clients agree first (tick box on online booking or the client page); off until they do.
ALTER TABLE businesses ADD COLUMN text_reminders boolean NOT NULL DEFAULT false;
ALTER TABLE clients ADD COLUMN text_ok boolean NOT NULL DEFAULT false;
-- When and how they agreed (carriers can ask for proof of consent). Ids and the source only.
ALTER TABLE clients ADD COLUMN text_ok_at timestamptz;
ALTER TABLE clients ADD COLUMN text_ok_source text CHECK (text_ok_source IN ('booking', 'staff', 'portal'));

-- What was texted (no message text, no phone number): one reminder per visit.
CREATE TABLE text_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reminder')),
  client_id uuid REFERENCES clients(id) ON DELETE SET NULL,
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  visit_date text,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'opted_out')),
  attempts integer NOT NULL DEFAULT 1,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE UNIQUE INDEX text_log_one_reminder ON text_log (appointment_id, visit_date) WHERE kind = 'reminder';
CREATE INDEX text_log_business ON text_log (business_id, created_at DESC);
