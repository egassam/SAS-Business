-- Job offers (owner, 2026-12-25): sent on their own, before the new-hire packet, to an employee or a contractor.
-- Names, email, job title, the offer's details, the letter, messages (a reason for declining is one), the signature and
-- the attached PDF are encrypted. Dates, statuses and pay rates are plain, as in hr_packets.
CREATE TABLE hr_offers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('employee','contractor')),
  name_enc           text NOT NULL,
  email_enc          text NOT NULL,
  job_title_enc      text NOT NULL,
  start_date         text NOT NULL CHECK (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  work_state         text NOT NULL CHECK (work_state ~ '^[A-Z]{2}$'),
  hourly_cents       integer NOT NULL DEFAULT 0 CHECK (hourly_cents >= 0),
  salary_cents       integer NOT NULL DEFAULT 0 CHECK (salary_cents >= 0),
  per_service_cents  integer NOT NULL DEFAULT 0 CHECK (per_service_cents >= 0),
  commission_bps     integer NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000),
  -- The last day they can answer, in the business's time zone.
  reply_by           text NOT NULL CHECK (reply_by ~ '^\d{4}-\d{2}-\d{2}$'),
  details_enc        text NOT NULL,
  -- The letter as it read when it was sent: what they sign.
  letter_enc         text NOT NULL,
  file_enc           bytea,
  file_name_enc      text,
  mime               text CHECK (mime = 'application/pdf'),
  size_bytes         integer,
  token_hash         text UNIQUE,
  status             text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','accepted','declined','withdrawn')),
  -- They asked something that hasn't been answered yet.
  question_open      boolean NOT NULL DEFAULT false,
  signature_enc      text,
  sent_at            timestamptz NOT NULL DEFAULT now(),
  answered_at        timestamptz,
  withdrawn_at       timestamptz,
  packet_id          uuid REFERENCES hr_packets(id) ON DELETE SET NULL,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hr_offers_business_idx ON hr_offers(business_id, created_at);
CREATE INDEX hr_offers_packet_idx ON hr_offers(packet_id) WHERE packet_id IS NOT NULL;

-- Questions and answers about an offer.
CREATE TABLE hr_offer_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  offer_id     uuid NOT NULL REFERENCES hr_offers(id) ON DELETE CASCADE,
  from_them    boolean NOT NULL,
  body_enc     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hr_offer_messages_offer_idx ON hr_offer_messages(offer_id, created_at);

ALTER TABLE hr_documents DROP CONSTRAINT hr_documents_kind_check;
ALTER TABLE hr_documents ADD CONSTRAINT hr_documents_kind_check CHECK (kind IN ('offer_letter','contractor_offer','contractor_agreement','confidentiality','confidentiality_contractor','handbook','custom'));

-- 'hr_packet' was never on this list, so emailing a new hire their link failed (found 2026-12-25).
ALTER TABLE email_log DROP CONSTRAINT email_log_kind_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_kind_check CHECK (kind IN ('reminder','confirmation','test','gift','intake','invite','client_change','business_notice','invoice','invoice_reminder','booking_refused','waitlist_offer','waitlist_joined','membership_welcome','membership_receipt','membership_failed','membership_renewal','membership_freeze','class_booked','class_spot','class_cancelled','portal_invite','class_reminder','class_pack','class_pack_low','class_pack_expiring','class_moved','hr_packet','hr_offer'));
