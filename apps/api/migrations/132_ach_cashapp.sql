-- Bank account (ACH) and Cash App Pay online, besides cards (owner, 2026-12-22: "Build ach and cash app").
-- Each business turns them on in More, Payments (off until checked); they also need turning on in its Stripe
-- account. For invoice pay links, the client portal and memberships. A bank payment counts as paid only when
-- Stripe says it cleared (3-5 business days); until then it's pending. Both are paid through Stripe like
-- cards, so the payment method stays 'card_online' (refunds and the books are the same) and `online_type`
-- says which: card, us_bank_account or cashapp. No card surcharge on either.
ALTER TABLE businesses
  ADD COLUMN ach_payments boolean NOT NULL DEFAULT false,
  ADD COLUMN cashapp_payments boolean NOT NULL DEFAULT false;

ALTER TABLE invoice_card_attempts ADD COLUMN method_type text NOT NULL DEFAULT 'card' CHECK (method_type IN ('card','us_bank_account','cashapp'));
ALTER TABLE portal_fee_payments ADD COLUMN method_type text NOT NULL DEFAULT 'card' CHECK (method_type IN ('card','us_bank_account','cashapp'));
ALTER TABLE membership_payments ADD COLUMN method_type text NOT NULL DEFAULT 'card' CHECK (method_type IN ('card','us_bank_account','cashapp'));

ALTER TABLE invoice_payments ADD COLUMN online_type text CHECK (online_type IN ('card','us_bank_account','cashapp'));
ALTER TABLE sale_payments ADD COLUMN online_type text CHECK (online_type IN ('card','us_bank_account','cashapp'));

-- What a membership's saved way to pay is: a card, a bank account or Cash App.
ALTER TABLE member_accounts ADD COLUMN pm_type text NOT NULL DEFAULT 'card' CHECK (pm_type IN ('card','us_bank_account','cashapp'));

-- When Stripe first said a bank payment was clearing ("processing"): a payment that fails after this emails the client and the business.
ALTER TABLE invoice_card_attempts ADD COLUMN processing_at timestamptz;
ALTER TABLE portal_fee_payments ADD COLUMN processing_at timestamptz;
ALTER TABLE membership_payments ADD COLUMN processing_at timestamptz;
