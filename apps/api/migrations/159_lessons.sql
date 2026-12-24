-- Tutoring and music lessons (owner, 2026-12-24): a parent with students, lesson notes, attendance and make-up lessons.

-- A student's parent: the parent is the contact (books, pays, gets the emails). One level only.
ALTER TABLE clients ADD COLUMN parent_id uuid REFERENCES clients(id) ON DELETE SET NULL;
CREATE INDEX clients_parent ON clients (parent_id) WHERE parent_id IS NOT NULL;

-- Linking: same business, one level, and the student takes the parent's phone, email and OK to text.
CREATE FUNCTION clients_family_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p clients%ROWTYPE;
BEGIN
  IF NEW.parent_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id) THEN RETURN NEW; END IF;
  SELECT * INTO p FROM clients WHERE id = NEW.parent_id;
  IF p.id IS NULL OR p.id = NEW.id OR p.business_id <> NEW.business_id OR p.parent_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM clients s WHERE s.parent_id = NEW.id) THEN
    RAISE EXCEPTION 'a student needs a parent in the same business, one level deep' USING ERRCODE = 'check_violation';
  END IF;
  NEW.email_enc := p.email_enc;
  NEW.phone_enc := p.phone_enc;
  NEW.text_ok := p.text_ok;
  NEW.text_ok_at := p.text_ok_at;
  NEW.text_ok_source := p.text_ok_source;
  -- Marketing goes to the parent once, not once for each child.
  NEW.marketing_emails := false;
  RETURN NEW;
END $$;
CREATE TRIGGER clients_family_link BEFORE INSERT OR UPDATE OF parent_id ON clients FOR EACH ROW EXECUTE FUNCTION clients_family_link();

-- One contact for the family, whichever screen changes it: from the parent to every student, and from a student to the parent.
CREATE FUNCTION clients_family_contact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE clients c SET email_enc = NEW.email_enc, phone_enc = NEW.phone_enc, text_ok = NEW.text_ok, text_ok_at = NEW.text_ok_at, text_ok_source = NEW.text_ok_source
   WHERE (c.parent_id = NEW.id OR c.id = NEW.parent_id)
     AND (c.email_enc, c.phone_enc, c.text_ok, c.text_ok_at, c.text_ok_source) IS DISTINCT FROM (NEW.email_enc, NEW.phone_enc, NEW.text_ok, NEW.text_ok_at, NEW.text_ok_source);
  RETURN NULL;
END $$;
CREATE TRIGGER clients_family_contact AFTER UPDATE OF email_enc, phone_enc, text_ok, text_ok_at, text_ok_source ON clients FOR EACH ROW
  WHEN ((NEW.email_enc, NEW.phone_enc, NEW.text_ok, NEW.text_ok_at, NEW.text_ok_source) IS DISTINCT FROM (OLD.email_enc, OLD.phone_enc, OLD.text_ok, OLD.text_ok_at, OLD.text_ok_source))
  EXECUTE FUNCTION clients_family_contact();

-- Its visits get attendance and a lesson note.
ALTER TABLE services ADD COLUMN lesson boolean NOT NULL DEFAULT false;

CREATE TABLE lesson_visits (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id              uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  client_id                uuid NOT NULL REFERENCES clients(id),
  appointment_id           uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  visit_date               text NOT NULL CHECK (visit_date ~ '^\d{4}-\d{2}-\d{2}$'),
  attendance               text CHECK (attendance IN ('came', 'late', 'missed')),
  -- What the teacher chose for a missed lesson.
  missed_choice            text CHECK (missed_choice IN ('charge', 'free', 'makeup')),
  marked_by                uuid REFERENCES users(id),
  -- When the make-up lesson was given, and which visit it was (none when it was marked by hand).
  made_up_on               text CHECK (made_up_on ~ '^\d{4}-\d{2}-\d{2}$'),
  made_up_appointment_id   uuid REFERENCES appointments(id) ON DELETE SET NULL,
  -- What was covered, what to practice, and the teacher's private note (encrypted JSON).
  content_enc              text,
  -- The parent (or an adult student) sees what was covered and what to practice in the portal.
  shared                   boolean NOT NULL DEFAULT false,
  author_user_id           uuid REFERENCES users(id),
  note_updated_at          timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (appointment_id, visit_date),
  CHECK ((attendance IS NOT DISTINCT FROM 'missed') = (missed_choice IS NOT NULL)),
  CHECK (made_up_on IS NULL OR missed_choice = 'makeup')
);
CREATE INDEX lesson_visits_client ON lesson_visits (client_id, visit_date DESC);
CREATE INDEX lesson_visits_business ON lesson_visits (business_id, visit_date DESC);
CREATE UNIQUE INDEX lesson_visits_made_up ON lesson_visits (made_up_appointment_id) WHERE made_up_appointment_id IS NOT NULL;

-- A new part: off for businesses that don't have it yet (turned on in More, Modules).
UPDATE businesses SET menu_off = array_append(menu_off, 'lessons') WHERE NOT 'lessons' = ANY(menu_off);
