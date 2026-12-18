-- Sales tax on No SAS Business subscriptions (owner, 2026-12-18: the accountant said yes).
-- Stripe Tax works it out; it's on once Stripe Tax is set up in No SAS Business's Stripe account.
-- No client or health information: flags and dates about the business's own plan.
ALTER TABLE platform_settings ADD COLUMN stripe_tax_on boolean NOT NULL DEFAULT false;
-- An existing subscription that had tax turned on: its owners are emailed once before the next bill.
ALTER TABLE businesses ADD COLUMN plan_tax_notice_due boolean NOT NULL DEFAULT false;
ALTER TABLE businesses ADD COLUMN plan_tax_noticed_at timestamptz;
-- Stripe couldn't work out the tax: the business needs to add its address in Manage billing.
ALTER TABLE businesses ADD COLUMN plan_tax_address_needed boolean NOT NULL DEFAULT false;
