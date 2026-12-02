-- Email campaigns to a business's own customers.
-- Each customer can say no to marketing emails (separate from appointment reminders).
ALTER TABLE clients ADD COLUMN marketing_emails boolean NOT NULL DEFAULT true;
-- The mailing address the law requires at the bottom of marketing emails.
ALTER TABLE businesses ADD COLUMN marketing_address_enc text;

CREATE TABLE campaigns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  state            text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','sending','sent','cancelled')),
  subject_enc      text NOT NULL,
  body_enc         text NOT NULL,
  button_text_enc  text,
  button_url       text,
  audience         text NOT NULL CHECK (audience IN ('all','lapsed','recent')),
  audience_days    integer NOT NULL DEFAULT 90 CHECK (audience_days IN (30,60,90,180,365)),
  created_by       uuid REFERENCES users(id),
  sent_by          uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz
);
CREATE INDEX campaigns_business_idx ON campaigns(business_id, created_at DESC);

-- Who a campaign goes to, chosen when it is sent. Ids and status only; the address
-- is read from the client (and their choice checked again) just before each email.
CREATE TABLE campaign_recipients (
  campaign_id  uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','skipped')),
  attempts     integer NOT NULL DEFAULT 0,
  error        text,
  sent_at      timestamptz,
  PRIMARY KEY (campaign_id, client_id)
);
CREATE INDEX campaign_recipients_pending_idx ON campaign_recipients(campaign_id) WHERE status = 'pending';
