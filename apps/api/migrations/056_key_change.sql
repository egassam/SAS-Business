-- Changing the data key (going online, part 6). The new key encrypts; the earlier
-- keys still read until the rekey job (src/rekey.ts) has encrypted every value
-- again with the new key, and redone the lookup hashes.

-- Locked records (signed notes and addenda, intake forms, agreements, account credit)
-- can't be changed. The rekey job may rewrite their encrypted columns only, and only
-- while it runs (it sets sas.rekeying for its own transaction): every other column must
-- stay exactly as it was, so the record's content can't change.
CREATE FUNCTION rekeying() RETURNS boolean AS $$
  SELECT coalesce(current_setting('sas.rekeying', true), '') = 'on'
$$ LANGUAGE sql STABLE;

CREATE FUNCTION only_encryption_changed(o jsonb, n jsonb) RETURNS boolean AS $$
  SELECT (SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(o) WHERE key NOT LIKE '%\_enc')
       = (SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(n) WHERE key NOT LIKE '%\_enc')
$$ LANGUAGE sql IMMUTABLE;

CREATE FUNCTION rekey_update_allowed(o jsonb, n jsonb) RETURNS boolean AS $$
  SELECT rekeying() AND only_encryption_changed(o, n)
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION soap_notes_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
    IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be changed'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION client_credit_block_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'account credit entries are never changed or deleted; add a correction instead';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION locked_unless_business_deleted() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION soap_addenda_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND deleting_business() <> ''
     AND EXISTS (SELECT 1 FROM soap_notes n WHERE n.id = OLD.note_id AND n.business_id::text = deleting_business()) THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'soap_addenda is append-only';
END;
$$ LANGUAGE plpgsql;

-- Each run of the rekey job: which key it encrypted to, how much it changed, and
-- whether it finished. Counts only.
CREATE TABLE rekey_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_id          text NOT NULL,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  values_changed  integer NOT NULL DEFAULT 0,
  files_changed   integer NOT NULL DEFAULT 0,
  lookups_changed integer NOT NULL DEFAULT 0,
  -- Values still on an earlier key when the run stopped (0: done).
  remaining       integer,
  error           text
);
