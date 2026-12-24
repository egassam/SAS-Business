-- Estimates (owner, 2026-12-24): a price for a job, sent as a private link the client approves or declines by typing
-- their name. Encrypted like invoices: what the work is, where, and who answered.
CREATE TABLE estimates (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id         uuid NOT NULL REFERENCES clients(id),
  -- Taken when it's first sent (EST-0001); drafts have none.
  number            integer,
  state             text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','sent','approved','declined','cancelled')),
  estimate_date     text NOT NULL CHECK (estimate_date ~ '^\d{4}-\d{2}-\d{2}$'),
  -- Its last good day; after it the client can't approve.
  expires_on        text NOT NULL CHECK (expires_on ~ '^\d{4}-\d{2}-\d{2}$'),
  note_enc          text,
  work_address_enc  text,
  tax_rate_bps      integer NOT NULL DEFAULT 0,
  total_cents       integer NOT NULL DEFAULT 0,
  deposit_kind      text CHECK (deposit_kind IN ('percent','amount')),
  deposit_value     integer,
  -- Set when it's approved: what the client owes before the work starts.
  deposit_cents     integer NOT NULL DEFAULT 0,
  -- Goes up with every change, so nobody approves something they didn't read.
  version           integer NOT NULL DEFAULT 1,
  token_enc         text,
  token_lookup      text UNIQUE,
  email_to_enc      text,
  sent_at           timestamptz,
  sent_by_email     boolean NOT NULL DEFAULT false,
  reminded_at       timestamptz,
  reminder_tries    integer NOT NULL DEFAULT 0,
  decided_at        timestamptz,
  -- The name the client typed; empty when the business marked it (decided_by).
  decided_name_enc  text,
  decided_by        uuid REFERENCES users(id),
  decline_note_enc  text,
  -- The note on Home about the answer was put away.
  seen_at           timestamptz,
  appointment_id    uuid REFERENCES appointments(id) ON DELETE SET NULL,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, number)
);
CREATE INDEX estimates_client_idx ON estimates(client_id);
CREATE INDEX estimates_waiting_idx ON estimates(sent_at) WHERE state = 'sent' AND sent_by_email AND reminded_at IS NULL;

CREATE TABLE estimate_lines (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_id          uuid NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
  position             integer NOT NULL,
  description_enc      text NOT NULL,
  quantity_hundredths  integer NOT NULL,
  unit_cents           integer NOT NULL,
  amount_cents         integer NOT NULL,
  taxable              boolean NOT NULL DEFAULT false,
  service_id           uuid REFERENCES services(id) ON DELETE SET NULL,
  -- An extra the client can check, and whether they did.
  optional             boolean NOT NULL DEFAULT false,
  chosen               boolean NOT NULL DEFAULT false
);
CREATE INDEX estimate_lines_estimate_idx ON estimate_lines(estimate_id, position);

-- Deposits: like online booking's, the money sits on the client's account credit until the invoice.
CREATE TABLE estimate_deposits (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id           uuid NOT NULL REFERENCES clients(id),
  estimate_id         uuid NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
  amount_cents        integer NOT NULL CHECK (amount_cents > 0),
  status              text NOT NULL DEFAULT 'paying' CHECK (status IN ('paying','paid','refunded','failed')),
  payment_intent_id   text,
  credit_entry_id     uuid REFERENCES client_credit_entries(id),
  -- The invoice payment it became.
  invoice_payment_id  uuid REFERENCES invoice_payments(id) ON DELETE SET NULL,
  refunded_cents      integer,
  created_at          timestamptz NOT NULL DEFAULT now(),
  settled_at          timestamptz
);
CREATE INDEX estimate_deposits_client_idx ON estimate_deposits(client_id);
-- One deposit at a time for each estimate.
CREATE UNIQUE INDEX estimate_deposits_one_idx ON estimate_deposits(estimate_id) WHERE status IN ('paying','paid');
CREATE INDEX estimate_deposits_paying_idx ON estimate_deposits(created_at) WHERE status = 'paying';

ALTER TABLE invoices ADD COLUMN estimate_id uuid REFERENCES estimates(id) ON DELETE SET NULL;
CREATE INDEX invoices_estimate_idx ON invoices(estimate_id) WHERE estimate_id IS NOT NULL;
ALTER TABLE businesses
  ADD COLUMN estimate_next_number  integer NOT NULL DEFAULT 1,
  ADD COLUMN estimate_valid_days   integer NOT NULL DEFAULT 30,
  ADD COLUMN estimate_remind_days  integer NOT NULL DEFAULT 3;
UPDATE businesses SET menu_off = array_append(menu_off, 'estimates') WHERE template_id <> 'services' AND NOT 'estimates' = ANY(menu_off);
