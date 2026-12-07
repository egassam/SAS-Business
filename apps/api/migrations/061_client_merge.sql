-- Merging two client records (owner, 2026-12-07). Locked records (signed notes,
-- intake forms, account credit) can't be changed. The merge may move them to the
-- kept client, and only that: it sets sas.merging_client to the duplicate's id for
-- its own transaction, and the row must belong to that duplicate and every column
-- but client_id must stay exactly as it was.
CREATE FUNCTION merge_update_allowed(o jsonb, n jsonb) RETURNS boolean AS $$
  SELECT coalesce(current_setting('sas.merging_client', true), '') <> ''
     AND o->>'client_id' = current_setting('sas.merging_client', true)
     AND (o - 'client_id') = (n - 'client_id')
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION soap_notes_lock() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
    IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF merge_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF OLD.signed_at IS NOT NULL THEN RAISE EXCEPTION 'signed notes cannot be changed'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION client_credit_block_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND merge_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'account credit entries are never changed or deleted; add a correction instead';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION locked_unless_business_deleted() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.business_id::text = deleting_business() THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND rekey_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND merge_update_allowed(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
