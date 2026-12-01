-- Clients cancel or reschedule one visit themselves, from a private link in their
-- confirmation or reminder email, up to 24 hours before it starts. Only the
-- token's SHA-256 is kept. A link is for one visit (appointment + date); it stops
-- working when the visit starts, is changed, or a newer link for it is sent.
CREATE TABLE visit_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  appointment_id  uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  visit_date      text NOT NULL CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  token_hash      text NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX visit_links_visit_idx ON visit_links(appointment_id, visit_date);

-- Emails about a client's own change: to the client, and the notice to the business.
ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice'));
