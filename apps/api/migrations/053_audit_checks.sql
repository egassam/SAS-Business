-- Activity log checks: the background jobs recompute every chain of the activity
-- log once a day (and an owner can check their own business's part any time).
-- Each run is kept here with what it found: chain keys and event numbers only.
CREATE TABLE audit_checks (
  id          bigserial PRIMARY KEY,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  -- NULL: the whole app (the daily check); otherwise the business that checked its own part.
  business_id uuid REFERENCES businesses(id) ON DELETE CASCADE,
  events      integer NOT NULL,
  chains      integer NOT NULL,
  -- [{"chain": "b:<id>" | "account" | "legacy", "seq": <first event that does not check out>}]
  broken      jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX audit_checks_scope_idx ON audit_checks (business_id, checked_at DESC);

ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','security_alert'));
