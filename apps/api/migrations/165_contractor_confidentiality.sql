-- A confidentiality agreement worded for 1099 contractors, next to the employees' one (the owner's attorney, 2026-12-24).
ALTER TABLE hr_documents DROP CONSTRAINT hr_documents_kind_check;
ALTER TABLE hr_documents ADD CONSTRAINT hr_documents_kind_check CHECK (kind IN ('offer_letter','contractor_agreement','confidentiality','confidentiality_contractor','handbook','custom'));
