-- Job addresses (owner, 2026-12-24): several places per client, each with a name; which one each visit is at.
-- Encrypted: a home address is a customer identifier. access_notes_enc (gate code, parking, a dog) is only for the
-- owner and the staff on that job, and is never emailed.
CREATE TABLE client_addresses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id         uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  label_enc         text NOT NULL,
  address_enc       text NOT NULL,
  access_notes_enc  text,
  is_main           boolean NOT NULL DEFAULT false,
  -- Taken off the client's list; visits already booked there still show it.
  archived_at       timestamptz,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (is_main AND archived_at IS NOT NULL))
);
CREATE INDEX client_addresses_client_idx ON client_addresses(client_id);
CREATE INDEX client_addresses_business_idx ON client_addresses(business_id);
CREATE UNIQUE INDEX client_addresses_main_idx ON client_addresses(client_id) WHERE is_main;
ALTER TABLE appointments ADD COLUMN address_id uuid REFERENCES client_addresses(id) ON DELETE SET NULL;
CREATE INDEX appointments_address_idx ON appointments(address_id) WHERE address_id IS NOT NULL;
-- A new part: on for home and professional services, off for every other business that doesn't have it yet.
UPDATE businesses SET menu_off = array_append(menu_off, 'job_addresses') WHERE template_id <> 'services' AND NOT 'job_addresses' = ANY(menu_off);
-- Where the work was done, as printed on the invoice: kept as it was, even if the client's address changes later.
ALTER TABLE invoices ADD COLUMN work_address_enc text;
