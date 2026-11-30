-- Intake forms: a health history and a consent to treatment, filled in by the
-- client at the front desk or through a private link, and signed by typing a
-- name. Answers and signatures are encrypted (health information). A signed form
-- is never changed or removed: a newer form is added instead, and the newest one
-- counts. signed_date (the business's local date) is kept plain so the schedule
-- can tell whether forms are needed without decrypting anything.

ALTER TABLE businesses
  ADD COLUMN intake_consent_text text,                       -- NULL = the built-in wording
  ADD COLUMN intake_privacy_notice boolean NOT NULL DEFAULT false, -- ask clients to confirm they received the Notice of Privacy Practices
  ADD COLUMN intake_link_days integer NOT NULL DEFAULT 7 CHECK (intake_link_days BETWEEN 1 AND 60);

-- A private link (or a front-desk session) for one client to fill in forms.
CREATE TABLE intake_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id     uuid NOT NULL REFERENCES clients(id),
  kinds         text[] NOT NULL CHECK (kinds <@ ARRAY['health_history','consent'] AND cardinality(kinds) > 0),
  token_hash    text NOT NULL UNIQUE,                        -- SHA-256 of the link's random token; the token itself is never stored
  mode          text NOT NULL CHECK (mode IN ('link','in_person')),
  expires_at    timestamptz NOT NULL,
  completed_at  timestamptz,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX intake_requests_client_idx ON intake_requests(client_id);

CREATE TABLE intake_forms (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id      uuid NOT NULL REFERENCES clients(id),
  kind           text NOT NULL CHECK (kind IN ('health_history','consent')),
  content_enc    text NOT NULL,                              -- the answers (or the consent wording agreed to), encrypted
  signature_enc  text NOT NULL,                              -- typed name, client or guardian, relationship; encrypted
  signed_at      timestamptz NOT NULL DEFAULT now(),
  signed_date    text NOT NULL CHECK (signed_date ~ '^\d{4}-\d{2}-\d{2}$'),
  request_id     uuid REFERENCES intake_requests(id),
  mode           text NOT NULL CHECK (mode IN ('link','in_person'))
);
CREATE INDEX intake_forms_client_idx ON intake_forms(client_id, kind, signed_at DESC);
CREATE INDEX intake_forms_business_idx ON intake_forms(business_id);
CREATE TRIGGER intake_forms_locked BEFORE UPDATE OR DELETE ON intake_forms
  FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake'));
