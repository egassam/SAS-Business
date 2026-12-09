-- No SAS Business subscriptions (owner, 2026-12-09: "Yes"; read-only after the trial; the admin page
-- for the owner's account only). Prices live in packages/core/src/subscription.ts (placeholders).
ALTER TABLE businesses
  ADD COLUMN plan_status          text NOT NULL DEFAULT 'none' CHECK (plan_status IN ('none','active','past_due','canceled','comped')),
  -- Businesses already here get the full free trial from today; new ones get it from the day they're made.
  ADD COLUMN trial_ends_at        timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  ADD COLUMN plan_customer_id     text,
  ADD COLUMN plan_subscription_id text UNIQUE,
  ADD COLUMN plan_past_due_since  timestamptz,
  ADD COLUMN plan_period_end      timestamptz,
  ADD COLUMN plan_synced_at       timestamptz;

-- The first business on the server is the No SAS Business owner's own (BCS Wellness): never billed,
-- and its owner is the No SAS Business admin.
UPDATE businesses SET plan_status = 'comped' WHERE id = (SELECT id FROM businesses ORDER BY created_at, id LIMIT 1);

-- No SAS Business's own Stripe account (separate from any business's), for subscriptions.
CREATE TABLE platform_settings (
  id                     boolean PRIMARY KEY DEFAULT true CHECK (id),
  stripe_publishable_key text,
  stripe_secret_enc      text,
  updated_at             timestamptz
);
INSERT INTO platform_settings DEFAULT VALUES;
