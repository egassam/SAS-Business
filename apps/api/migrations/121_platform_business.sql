-- No SAS Business's own business (owner, 2026-12-18: "I need to get my two different businesses separated").
-- The admin page, the early list, software subscriptions and No SAS Business's own books live there,
-- apart from the owner's practice (BCS Wellness). At most one; never billed. No client information.
ALTER TABLE businesses ADD COLUMN is_platform boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX businesses_one_platform ON businesses (is_platform) WHERE is_platform AND closed_at IS NULL;
