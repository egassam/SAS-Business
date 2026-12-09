-- First-year price (owner, 2026-12-09): $49 a month with a 1-year commitment, then $59; or $59 month
-- to month. plan_term is how the business pays now; plan_intro_ends_at, once set, also means the
-- business has had its first-year price (it's offered once).
ALTER TABLE businesses
  ADD COLUMN plan_term              text CHECK (plan_term IN ('intro','monthly')),
  ADD COLUMN plan_intro_ends_at     timestamptz,
  ADD COLUMN plan_intro_reminded_at timestamptz,
  -- When Stripe will end the subscription (a cancel), if it's set to.
  ADD COLUMN plan_cancel_at         timestamptz;
