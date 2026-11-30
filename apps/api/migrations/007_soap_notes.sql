-- SOAP notes. The whole note is encrypted (it is health information). Once
-- signed, a note can never change: the database itself refuses. Corrections
-- are added as addenda, which are also never changed.
CREATE TABLE soap_notes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES clients(id),
  appointment_id  uuid REFERENCES appointments(id),
  visit_date      text CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  author_user_id  uuid NOT NULL REFERENCES users(id),
  content_enc     text NOT NULL,
  signed_at       timestamptz,
  signed_by       uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX soap_notes_client_idx ON soap_notes(client_id);
CREATE UNIQUE INDEX soap_notes_visit_idx ON soap_notes(appointment_id, visit_date) WHERE appointment_id IS NOT NULL;

CREATE FUNCTION soap_notes_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be changed'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER soap_notes_locked BEFORE UPDATE OR DELETE ON soap_notes FOR EACH ROW EXECUTE FUNCTION soap_notes_lock();

CREATE TABLE soap_addenda (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id         uuid NOT NULL REFERENCES soap_notes(id),
  author_user_id  uuid NOT NULL REFERENCES users(id),
  text_enc        text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER soap_addenda_locked BEFORE UPDATE OR DELETE ON soap_addenda FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();
