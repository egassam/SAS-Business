-- Replace QuickBooks part 7 (owner, 2026-12-16): a look-only Accountant role, and the quarterly
-- estimated tax helper (settings per business and year, payments made, reminder emails sent).
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner','admin','manager','staff','bookkeeper','accountant','front_desk'));
ALTER TABLE team_invitations DROP CONSTRAINT team_invitations_role_check;
ALTER TABLE team_invitations ADD CONSTRAINT team_invitations_role_check CHECK (role IN ('admin','manager','staff','bookkeeper','accountant','front_desk'));

-- Estimated taxes: the business's choices for a tax year. Each owner's filing status, other income and last
-- year's tax are encrypted (people_enc, JSON keyed by owner index).
CREATE TABLE est_tax_settings (
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  year INT NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  method TEXT NOT NULL DEFAULT 'projection' CHECK (method IN ('projection','safe_harbor')),
  state_rate_bps INT NOT NULL DEFAULT 0 CHECK (state_rate_bps BETWEEN 0 AND 2000),
  people_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES users(id),
  PRIMARY KEY (business_id, year)
);

-- Payments made (tracking only: the money itself goes in the books as owner money or a bank line).
CREATE TABLE est_tax_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  year INT NOT NULL,
  quarter SMALLINT NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  owner_idx INT NOT NULL DEFAULT 0,
  kind TEXT NOT NULL CHECK (kind IN ('federal','state')),
  paid_on DATE NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX est_tax_payments_year_idx ON est_tax_payments (business_id, year) WHERE deleted_at IS NULL;

-- Reminder emails sent (one per quarter).
CREATE TABLE est_tax_reminders (
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  year INT NOT NULL,
  quarter SMALLINT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, year, quarter)
);
