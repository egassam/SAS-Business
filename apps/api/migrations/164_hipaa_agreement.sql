-- The HIPAA agreement customers sign with No SAS Business (owner, 2026-12-24; wording reviewed by the owner's attorney).
-- Our side's legal name, mailing address and signer (encrypted JSON), entered on the admin page. NULL: nobody is asked to sign.
ALTER TABLE platform_settings ADD COLUMN hipaa_agreement_enc text;
-- Each signature with the exact wording signed. Kept after a business is deleted (HIPAA asks for 6 years), so no foreign keys. No client information.
CREATE TABLE hipaa_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  user_id uuid NOT NULL,
  version text NOT NULL,
  -- JSON: the document as shown, the customer's legal name, and who signed for each side.
  signed_enc text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hipaa_agreements_business ON hipaa_agreements (business_id, signed_at DESC);
CREATE FUNCTION hipaa_agreements_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Re-encrypting with a new data key changes only signed_enc.
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.business_id, NEW.user_id, NEW.version, NEW.signed_at) IS NOT DISTINCT FROM (OLD.id, OLD.business_id, OLD.user_id, OLD.version, OLD.signed_at) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'signed agreements are never changed or deleted';
END $$;
CREATE TRIGGER hipaa_agreements_locked BEFORE UPDATE OR DELETE ON hipaa_agreements FOR EACH ROW EXECUTE FUNCTION hipaa_agreements_locked();
