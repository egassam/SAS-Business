-- Personal training forms (owner, 2026-12-23): "We need a separate intake form for personal training and a different form
-- for the trainer to fill out after each visit." The owner marks which services are personal training: those visits get
-- the training intake form and the trainer's visit form; every other visit keeps the health history, consent and SOAP note.
ALTER TABLE services ADD COLUMN training boolean NOT NULL DEFAULT false;
UPDATE services SET training = true
 WHERE specialty = 'personal_training'
    OR name ~* '\m(personal train(ing|er)|training (session|visit)|partner training|strength training|fitness (assessment|training))\M';

ALTER TABLE intake_requests DROP CONSTRAINT intake_requests_kinds_check;
ALTER TABLE intake_requests ADD CONSTRAINT intake_requests_kinds_check CHECK (kinds <@ ARRAY['health_history','training','consent','insurance'] AND cardinality(kinds) > 0);
ALTER TABLE intake_forms DROP CONSTRAINT intake_forms_kind_check;
ALTER TABLE intake_forms ADD CONSTRAINT intake_forms_kind_check CHECK (kind IN ('health_history','training','consent','insurance'));

-- The trainer's form for one visit. A draft is saved as it's typed; finished, it's locked and only takes additions.
CREATE TABLE training_visits (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES clients(id),
  appointment_id  uuid REFERENCES appointments(id),
  visit_date      text NOT NULL CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  author_user_id  uuid NOT NULL REFERENCES users(id),
  -- Exercises, how the client did, the plan for next time, measurements and notes; encrypted.
  content_enc     text NOT NULL,
  finished_at     timestamptz,
  finished_by     uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX training_visits_client ON training_visits (client_id, visit_date DESC);
CREATE INDEX training_visits_business ON training_visits (business_id, visit_date);
CREATE UNIQUE INDEX training_visits_visit ON training_visits (appointment_id, visit_date) WHERE appointment_id IS NOT NULL;

CREATE FUNCTION training_visits_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
    IF OLD.finished_at IS NOT NULL THEN RAISE EXCEPTION 'finished visit forms cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF merge_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF OLD.finished_at IS NOT NULL THEN RAISE EXCEPTION 'finished visit forms cannot be changed'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER training_visits_locked BEFORE UPDATE OR DELETE ON training_visits FOR EACH ROW EXECUTE FUNCTION training_visits_lock();

CREATE TABLE training_visit_additions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  visit_id        uuid NOT NULL REFERENCES training_visits(id),
  author_user_id  uuid NOT NULL REFERENCES users(id),
  text_enc        text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX training_visit_additions_visit ON training_visit_additions (visit_id);
CREATE TRIGGER training_visit_additions_locked BEFORE UPDATE OR DELETE ON training_visit_additions FOR EACH ROW EXECUTE FUNCTION locked_unless_business_deleted();
