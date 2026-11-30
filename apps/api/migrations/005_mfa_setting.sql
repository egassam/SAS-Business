-- Owners of health-care businesses can choose whether two-step sign-in is required.
-- On by default; turning it off is recorded in the audit log.
ALTER TABLE businesses ADD COLUMN require_mfa boolean NOT NULL DEFAULT true;
