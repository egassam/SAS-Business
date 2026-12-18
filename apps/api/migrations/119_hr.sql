-- HR: onboarding packets for new employees and 1099 contractors (owner, 2026-12-18).
-- Names, contact details, tax forms, Social Security numbers, bank accounts, I-9 answers,
-- signatures, document wording and uploaded copies are all encrypted. Dates, statuses and
-- pay rates are plain so lists and reminders work; they hold no health information.

-- The business's documents to sign: the app's ready-made ones (changed or not) and uploads.
CREATE TABLE hr_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('offer_letter','contractor_agreement','confidentiality','handbook','custom')),
  applies_to   text NOT NULL CHECK (applies_to IN ('employee','contractor','both')),
  title_enc    text NOT NULL,
  -- The wording (with {{name}} and the other placeholders), or null for an uploaded file.
  body_enc     text,
  file_enc     bytea,
  mime         text,
  size_bytes   integer,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz,
  CHECK ((body_enc IS NULL) <> (file_enc IS NULL))
);
CREATE INDEX hr_documents_business_idx ON hr_documents(business_id);

CREATE TABLE hr_packets (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('employee','contractor')),
  name_enc           text NOT NULL,
  email_enc          text NOT NULL,
  job_title_enc      text,
  start_date         text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  work_state         text NOT NULL CHECK (work_state ~ '^[A-Z]{2}$'),
  hourly_cents       integer NOT NULL DEFAULT 0 CHECK (hourly_cents >= 0),
  salary_cents       integer NOT NULL DEFAULT 0 CHECK (salary_cents >= 0),
  per_service_cents  integer NOT NULL DEFAULT 0 CHECK (per_service_cents >= 0),
  commission_bps     integer NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000),
  ask_license        boolean NOT NULL DEFAULT false,
  ask_insurance      boolean NOT NULL DEFAULT false,
  -- The documents to sign, as they read when the packet was made (titles and filled-in wording).
  docs_enc           text NOT NULL,
  token_hash         text UNIQUE,
  expires_at         timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','submitted','approved','cancelled')),
  answers_enc        text,
  tax_id_enc         text,
  tax_id_last4_enc   text,
  routing_enc        text,
  account_enc        text,
  signature_enc      text,
  submitted_at       timestamptz,
  i9_section2_enc    text,
  i9_section2_at     timestamptz,
  i9_section2_by     uuid REFERENCES users(id),
  new_hire_reported_on text CHECK (new_hire_reported_on ~ '^\d{4}-\d{2}-\d{2}$'),
  approved_at        timestamptz,
  approved_by        uuid REFERENCES users(id),
  payroll_person_id  uuid REFERENCES payroll_people(id) ON DELETE SET NULL,
  vendor_id          uuid REFERENCES vendors(id) ON DELETE SET NULL,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  cancelled_at       timestamptz
);
CREATE INDEX hr_packets_business_idx ON hr_packets(business_id, created_at);

-- Copies: licenses, insurance, I-9 document copies. Uploaded by the new hire (from their link) or the owner.
CREATE TABLE hr_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  packet_id    uuid NOT NULL REFERENCES hr_packets(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('license','insurance','id_document','other')),
  label_enc    text,
  expires_on   text CHECK (expires_on ~ '^\d{4}-\d{2}-\d{2}$'),
  mime         text NOT NULL,
  size_bytes   integer NOT NULL,
  file_enc     bytea NOT NULL,
  from_hire    boolean NOT NULL DEFAULT false,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  reminded_soon_at timestamptz,
  reminded_expired_at timestamptz
);
CREATE INDEX hr_files_packet_idx ON hr_files(packet_id);
CREATE INDEX hr_files_expiry_idx ON hr_files(expires_on) WHERE deleted_at IS NULL AND expires_on IS NOT NULL;
