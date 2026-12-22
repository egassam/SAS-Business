-- Insurance billing: payers, each client's coverage, the practice's own procedure codes, and paper CMS-1500 claims.
-- Everything about a client (coverage, diagnoses, services, notes on an answer) is encrypted; amounts, dates sent and
-- status are plain so lists and totals work, as in sales.

-- Off to begin with for everyone (Modules, Also in your menu): most businesses don't bill insurance.
UPDATE businesses SET menu_off = array_append(menu_off, 'insurance') WHERE NOT 'insurance' = ANY(menu_off);
ALTER TABLE businesses
  -- Nudges printing on the red form, in hundredths of an inch (right and down).
  ADD COLUMN claim_print_x integer NOT NULL DEFAULT 0 CHECK (claim_print_x BETWEEN -100 AND 100),
  ADD COLUMN claim_print_y integer NOT NULL DEFAULT 0 CHECK (claim_print_y BETWEEN -100 AND 100),
  ADD COLUMN claim_next_number integer NOT NULL DEFAULT 1001;

CREATE TABLE insurance_payers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('medicare','medicaid','tricare','champva','group','feca','other')),
  address text NOT NULL DEFAULT '', city text NOT NULL DEFAULT '', state text NOT NULL DEFAULT '', zip text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX insurance_payers_business_idx ON insurance_payers(business_id);

-- Typed in by the practice (the CPT code set is licensed by the AMA and isn't included).
CREATE TABLE procedure_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{5}$'),
  modifiers text[] NOT NULL DEFAULT '{}',
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 120),
  charge_cents integer NOT NULL CHECK (charge_cents BETWEEN 0 AND 10000000),
  units integer NOT NULL DEFAULT 1 CHECK (units BETWEEN 1 AND 99),
  service_id uuid REFERENCES services(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX procedure_codes_business_idx ON procedure_codes(business_id);

-- The client's details as the insurance has them (name, date of birth, sex, address).
CREATE TABLE client_billing (
  client_id uuid PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  details_enc text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_billing_business_idx ON client_billing(business_id);

CREATE TABLE client_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  payer_id uuid NOT NULL REFERENCES insurance_payers(id),
  -- 1 pays first, 2 second.
  rank integer NOT NULL DEFAULT 1 CHECK (rank IN (1,2)),
  details_enc text NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_policies_client_idx ON client_policies(client_id);

CREATE TABLE claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id),
  policy_id uuid NOT NULL REFERENCES client_policies(id),
  number integer NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','partly_paid','paid','denied','closed')),
  details_enc text NOT NULL,
  -- Everything on the form as it was when it was marked as sent.
  sent_enc text,
  sent_on text CHECK (sent_on ~ '^\d{4}-\d{2}-\d{2}$'),
  -- A denial from before it was corrected and sent again no longer counts.
  sent_at timestamptz,
  total_cents integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  -- Paid already by the first insurance (for a claim to the second one).
  prior_paid_cents integer NOT NULL DEFAULT 0 CHECK (prior_paid_cents >= 0),
  first_claim_id uuid REFERENCES claims(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, number),
  CHECK (status = 'draft' OR (sent_on IS NOT NULL AND sent_enc IS NOT NULL))
);
CREATE INDEX claims_client_idx ON claims(client_id);
CREATE UNIQUE INDEX claims_one_second ON claims(first_claim_id) WHERE first_claim_id IS NOT NULL;

-- Each answer from the insurer: paid, adjusted, the client's part, or denied. Money taken back is a minus.
CREATE TABLE claim_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  claim_id uuid NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  answer_date text NOT NULL CHECK (answer_date ~ '^\d{4}-\d{2}-\d{2}$'),
  paid_cents integer NOT NULL DEFAULT 0,
  adjustment_cents integer NOT NULL DEFAULT 0,
  client_cents integer NOT NULL DEFAULT 0,
  method text NOT NULL DEFAULT 'check' CHECK (method IN ('check','bank')),
  denied boolean NOT NULL DEFAULT false,
  -- Check number and why, which can say something about the client.
  note_enc text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE INDEX claim_answers_claim_idx ON claim_answers(claim_id);
CREATE INDEX claim_answers_date_idx ON claim_answers(business_id, answer_date);
