-- Statements for insurance in the client portal (owner, 2026-12-14): a superbill a client can print or save
-- as a PDF. The business's tax ID (encrypted), its NPI and each provider's license number and NPI are
-- entered once by the owner. They are the business's and providers' own details, not client information.
ALTER TABLE businesses
  ADD COLUMN statement_tax_id_enc text,
  ADD COLUMN statement_npi        text CHECK (statement_npi ~ '^\d{10}$');
ALTER TABLE memberships
  ADD COLUMN license_number text CHECK (char_length(license_number) BETWEEN 1 AND 80),
  ADD COLUMN provider_npi   text CHECK (provider_npi ~ '^\d{10}$');
