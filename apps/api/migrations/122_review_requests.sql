-- Automatic review requests (owner, 2026-12-20): a fourth automatic email, "review", sent the day after a
-- visit, at most once every 6 months per client. Staff can tick "Don't ask this client for reviews".
-- The log's occasion is the visit date ('manual-<date>' when sent by hand from the client's page).
ALTER TABLE auto_emails DROP CONSTRAINT auto_emails_kind_check;
ALTER TABLE auto_emails ADD CONSTRAINT auto_emails_kind_check CHECK (kind IN ('miss_you', 'first_visit', 'birthday', 'review'));
ALTER TABLE auto_email_log DROP CONSTRAINT auto_email_log_kind_check;
ALTER TABLE auto_email_log ADD CONSTRAINT auto_email_log_kind_check CHECK (kind IN ('miss_you', 'first_visit', 'birthday', 'review'));
ALTER TABLE clients ADD COLUMN review_requests_off boolean NOT NULL DEFAULT false;
