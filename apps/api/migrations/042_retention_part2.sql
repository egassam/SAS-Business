-- Customer retention, part 2: birthdays, who referred whom, automatic emails, rewards.

-- Birthday as month and day only ("MM-DD"), encrypted (a date of birth identifies a person).
-- Who referred the client: another client of the same business (ids only).
ALTER TABLE clients
  ADD COLUMN birthday_enc text,
  ADD COLUMN referred_by uuid REFERENCES clients(id);

-- Automatic emails: one setting per kind per business. Wording encrypted.
--   miss_you     some days after a client passes their usual time without booking
--   first_visit  a thank-you some days after their first visit
--   birthday     on their birthday
CREATE TABLE auto_emails (
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('miss_you', 'first_visit', 'birthday')),
  enabled          boolean NOT NULL DEFAULT false,
  days             integer NOT NULL DEFAULT 0 CHECK (days BETWEEN 0 AND 60),
  subject_enc      text NOT NULL,
  body_enc         text NOT NULL,
  button_text_enc  text,
  button_url       text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, kind)
);

-- Each automatic email to each client, once per occasion (the last visit date for
-- miss_you, 'first' for first_visit, the year for birthday). Ids and status only.
CREATE TABLE auto_email_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id    uuid NOT NULL REFERENCES clients(id),
  kind         text NOT NULL CHECK (kind IN ('miss_you', 'first_visit', 'birthday')),
  occasion     text NOT NULL,
  status       text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  attempts     integer NOT NULL DEFAULT 1,
  error        text,
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, kind, occasion)
);
CREATE INDEX auto_email_log_business_idx ON auto_email_log(business_id, created_at);

-- Rewards, paid as account credit. Off while null.
ALTER TABLE businesses
  ADD COLUMN loyalty_visits integer CHECK (loyalty_visits BETWEEN 2 AND 50),
  ADD COLUMN loyalty_credit_cents integer CHECK (loyalty_credit_cents BETWEEN 1 AND 100000),
  ADD COLUMN referral_credit_cents integer CHECK (referral_credit_cents BETWEEN 1 AND 100000);

-- A new kind of account credit: a reward (+, no money in).
ALTER TABLE client_credit_entries DROP CONSTRAINT client_credit_entries_kind_check;
ALTER TABLE client_credit_entries ADD CONSTRAINT client_credit_entries_kind_check
  CHECK (kind IN ('opening','received','used','returned','paid_back','adjusted','reward'));
ALTER TABLE client_credit_entries DROP CONSTRAINT client_credit_entries_check;
ALTER TABLE client_credit_entries ADD CONSTRAINT client_credit_entries_check
  CHECK ((kind IN ('opening','returned','received','reward') AND amount_cents > 0) OR (kind IN ('used','paid_back') AND amount_cents < 0) OR kind = 'adjusted');

-- Each reward once: loyalty for the Nth visit (occasion = the visit count), referral
-- for the referred client's first visit (occasion = that client's id).
CREATE TABLE client_rewards (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id        uuid NOT NULL REFERENCES clients(id),
  kind             text NOT NULL CHECK (kind IN ('loyalty', 'referral')),
  occasion         text NOT NULL,
  sale_id          uuid REFERENCES sales(id),
  credit_entry_id  uuid NOT NULL REFERENCES client_credit_entries(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, kind, occasion)
);
CREATE INDEX client_rewards_business_idx ON client_rewards(business_id, created_at);
