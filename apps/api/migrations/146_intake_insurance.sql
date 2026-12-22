-- The insurance part of the intake form (owner, 2026-12-22): the client types their insurance once, staff compare it
-- with the photo of the card, and it fills in the client's coverage and claims. SOAP notes can make the draft claim.

ALTER TABLE intake_requests DROP CONSTRAINT intake_requests_kinds_check;
ALTER TABLE intake_requests ADD CONSTRAINT intake_requests_kinds_check CHECK (kinds <@ ARRAY['health_history','consent','insurance'] AND cardinality(kinds) > 0);
-- Wrong dates of birth typed to see what's on file; a few and it stops for that link.
ALTER TABLE intake_requests ADD COLUMN prefill_tries integer NOT NULL DEFAULT 0;
ALTER TABLE intake_forms DROP CONSTRAINT intake_forms_kind_check;
ALTER TABLE intake_forms ADD CONSTRAINT intake_forms_kind_check CHECK (kind IN ('health_history','consent','insurance'));

-- NULL = the app's starter wording for sharing records with the insurer and having it pay the practice.
ALTER TABLE businesses ADD COLUMN intake_insurance_text text;

-- Where each signed insurance form stands: waiting for staff to compare it with the card, used, set aside, or
-- nothing to do (the same as on file, or no insurance).
CREATE TABLE intake_insurance_checks (
  form_id uuid PRIMARY KEY REFERENCES intake_forms(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('waiting','used','set_aside','nothing')),
  done_by uuid REFERENCES users(id),
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX intake_insurance_checks_business_idx ON intake_insurance_checks(business_id) WHERE status = 'waiting';

-- Photos of the insurance cards, encrypted. Policy 0 pays first, 1 second.
CREATE TABLE intake_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  form_id uuid NOT NULL REFERENCES intake_forms(id) ON DELETE CASCADE,
  policy smallint NOT NULL CHECK (policy IN (0,1)),
  side text NOT NULL CHECK (side IN ('front','back')),
  file_enc bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (form_id, policy, side)
);
CREATE INDEX intake_cards_business_idx ON intake_cards(business_id);

-- The signed note a draft claim was made from: one claim per note.
ALTER TABLE claims ADD COLUMN note_id uuid REFERENCES soap_notes(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX claims_one_per_note ON claims(note_id) WHERE note_id IS NOT NULL;
