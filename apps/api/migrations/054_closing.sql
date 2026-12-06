-- Closing a business (owner, 2026-12-06): the owner closes it, it waits 30 days (the
-- owner can reopen it), then everything in it is deleted except the activity log
-- (ids only, kept 6 years). Closing your own account removes your name and email.

ALTER TABLE businesses
  ADD COLUMN closed_at    timestamptz,
  ADD COLUMN closed_by    uuid REFERENCES users(id),
  ADD COLUMN delete_after timestamptz,
  ADD CONSTRAINT businesses_closed_check CHECK ((closed_at IS NULL) = (delete_after IS NULL));
CREATE INDEX businesses_delete_after_idx ON businesses(delete_after) WHERE delete_after IS NOT NULL;

ALTER TABLE users ADD COLUMN closed_at timestamptz;

-- Locked records (signed notes and forms, agreements, account credit) can never be
-- changed or deleted, except while the app deletes the whole business they belong to:
-- the deletion sets sas.deleting_business to that business's id for its transaction only.
CREATE FUNCTION deleting_business() RETURNS text AS $$
  SELECT coalesce(current_setting('sas.deleting_business', true), '')
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION soap_notes_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
    IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be changed'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION client_credit_block_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'account credit entries are never changed or deleted; add a correction instead';
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION locked_unless_business_deleted() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION soap_addenda_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND deleting_business() <> ''
     AND EXISTS (SELECT 1 FROM soap_notes n WHERE n.id = OLD.note_id AND n.business_id::text = deleting_business()) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'soap_addenda is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER intake_forms_locked ON intake_forms;
CREATE TRIGGER intake_forms_locked BEFORE UPDATE OR DELETE ON intake_forms FOR EACH ROW EXECUTE FUNCTION locked_unless_business_deleted();
DROP TRIGGER staff_agreements_locked ON staff_agreements;
CREATE TRIGGER staff_agreements_locked BEFORE UPDATE OR DELETE ON staff_agreements FOR EACH ROW EXECUTE FUNCTION locked_unless_business_deleted();
DROP TRIGGER soap_addenda_locked ON soap_addenda;
CREATE TRIGGER soap_addenda_locked BEFORE UPDATE OR DELETE ON soap_addenda FOR EACH ROW EXECUTE FUNCTION soap_addenda_lock();
