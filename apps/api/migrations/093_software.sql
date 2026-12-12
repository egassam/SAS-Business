-- Software company module (owner, 2026-12-12): a software company's subscribers, subscriptions,
-- invoices and Stripe fees and refunds, read from its own Stripe account (all of history the first
-- time, then kept up to date). Look only: changes are made in Stripe.
-- Customer names and emails identify people: encrypted with FieldCrypto (name_enc, email_enc).
-- Stripe ids, amounts, dates, statuses and the customer's billing state are kept as they are.

ALTER TABLE businesses
  ADD COLUMN software_synced_at   timestamptz,
  -- Plain words for the last sync's problem (never a key, a name or Stripe's raw message), or null.
  ADD COLUMN software_sync_error  text,
  -- The first full read of every past object has finished.
  ADD COLUMN software_history_done boolean NOT NULL DEFAULT false;

CREATE TABLE software_customers (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  stripe_id    text NOT NULL,
  name_enc     text,
  email_enc    text,
  country      char(2),
  state        varchar(3),
  created_on   date NOT NULL,
  deleted      boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, stripe_id)
);

CREATE TABLE software_subscriptions (
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  stripe_id        text NOT NULL,
  customer_id      text NOT NULL,
  status           text NOT NULL,
  -- What one billing period costs (all items), in cents, before tax and discounts.
  amount_cents     bigint NOT NULL,
  interval         text NOT NULL CHECK (interval IN ('day','week','month','year')),
  interval_count   integer NOT NULL DEFAULT 1,
  -- Product or price names, e.g. "Pro plan x 3".
  plan             text NOT NULL DEFAULT '',
  quantity         integer NOT NULL DEFAULT 1,
  created_on       date NOT NULL,
  trial_end        date,
  ended_on         date,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  period_end       date,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, stripe_id)
);
CREATE INDEX software_subscriptions_customer ON software_subscriptions (business_id, customer_id);

CREATE TABLE software_invoices (
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  stripe_id        text NOT NULL,
  customer_id      text,
  subscription_id  text,
  status           text NOT NULL,
  -- Before tax (after discounts), the tax Stripe collected, and what was paid.
  subtotal_cents   bigint NOT NULL DEFAULT 0,
  tax_cents        bigint NOT NULL DEFAULT 0,
  paid_cents       bigint NOT NULL DEFAULT 0,
  created_on       date NOT NULL,
  paid_on          date,
  period_start     date,
  period_end       date,
  -- A card was tried and refused (open, attempted).
  failed           boolean NOT NULL DEFAULT false,
  -- The customer's billing state when it was billed (US only), for sales by state.
  country          char(2),
  state            varchar(3),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, stripe_id)
);
CREATE INDEX software_invoices_paid ON software_invoices (business_id, paid_on);
CREATE INDEX software_invoices_customer ON software_invoices (business_id, customer_id);

-- Stripe's balance: its fees (on each payment and its own billing fees) and refunds.
CREATE TABLE software_balance (
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  stripe_id    text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('fee','refund')),
  on_date      date NOT NULL,
  -- Positive cents: a fee paid to Stripe, or money refunded to a customer.
  cents        bigint NOT NULL,
  created_ts   bigint NOT NULL,
  PRIMARY KEY (business_id, stripe_id, kind)
);
CREATE INDEX software_balance_date ON software_balance (business_id, on_date);
