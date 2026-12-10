-- One-button import (owner, 2026-12-10): gift certificates brought over from another program.
-- Their money was taken (and, on a cash basis, counted as income) before No SAS Business, so it
-- isn't counted as income again here; what's left on them is still owed to whoever holds them.
ALTER TABLE gift_certificates ADD COLUMN opening boolean NOT NULL DEFAULT false;

-- Codes brought over from another program (often short and numbered, like GC-1001) may repeat between
-- businesses, so a code is unique within its business. Every lookup already names the business; codes
-- made here are still checked against all businesses before use.
ALTER TABLE gift_certificates DROP CONSTRAINT IF EXISTS gift_certificates_code_lookup_key;
CREATE UNIQUE INDEX IF NOT EXISTS gift_certificates_business_code ON gift_certificates (business_id, code_lookup);
