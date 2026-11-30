-- The activity (audit) log is split into one table per month (partitions), so
-- it stays fast as it grows and old months can later be archived as a unit.
-- Every event is copied over unchanged (same seq, same hashes), so the hash
-- chains still check out. The append-only protections move to the new table:
-- row edits and deletes are refused on every month, and emptying the whole log
-- or any one month is refused too.
--
-- audit_chain_heads remembers the last event of each chain, so writing an event
-- does not have to search every month for the one before it.

-- 1. Last event of each per-business (and the account) chain.
CREATE TABLE audit_chain_heads (
  chain_key  text PRIMARY KEY,
  last_seq   bigint NOT NULL,
  last_hash  text NOT NULL
);
INSERT INTO audit_chain_heads (chain_key, last_seq, last_hash)
SELECT DISTINCT ON (chain_key) chain_key, seq, hash
  FROM audit_events WHERE chain_key IS NOT NULL
 ORDER BY chain_key, seq DESC;

-- 2. The new log, split by month. The primary key must include the month column.
ALTER TABLE audit_events RENAME TO audit_events_before_months;
ALTER INDEX audit_events_pkey RENAME TO audit_events_before_months_pkey;
ALTER INDEX audit_business_idx RENAME TO audit_before_months_business_idx;
ALTER INDEX audit_chain_idx RENAME TO audit_before_months_chain_idx;
ALTER SEQUENCE audit_events_seq_seq OWNED BY NONE;
CREATE TABLE audit_events (
  seq            bigint NOT NULL DEFAULT nextval('audit_events_seq_seq'),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_user_id  uuid,
  business_id    uuid,
  action         text NOT NULL,
  resource_type  text,
  resource_id    text,
  outcome        text NOT NULL CHECK (outcome IN ('success','denied','failure')),
  ip             text,
  metadata       jsonb NOT NULL DEFAULT '{}',
  prev_hash      text NOT NULL,
  hash           text NOT NULL,
  chain_key      text,
  PRIMARY KEY (seq, occurred_at)
) PARTITION BY RANGE (occurred_at);
ALTER SEQUENCE audit_events_seq_seq OWNED BY audit_events.seq;

-- 3. Creates the table for one month (if missing), protected against emptying.
--    Months are in UTC. Called ahead of time by the upkeep job, and on demand
--    if an event ever arrives for a month that has no table yet.
CREATE FUNCTION audit_ensure_month(month_start date) RETURNS void AS $$
DECLARE
  first date := date_trunc('month', month_start)::date;
  name text := 'audit_events_' || to_char(first, 'YYYY_MM');
BEGIN
  IF to_regclass(name) IS NOT NULL THEN RETURN; END IF;
  EXECUTE format(
    'CREATE TABLE %I PARTITION OF audit_events FOR VALUES FROM (%L) TO (%L)',
    name, first::timestamp AT TIME ZONE 'UTC', (first + interval '1 month')::timestamp AT TIME ZONE 'UTC');
  EXECUTE format(
    'CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION audit_events_block_change()',
    name);
END $$ LANGUAGE plpgsql;

-- Every month from the first one through the month of through_date.
CREATE FUNCTION audit_ensure_months(from_date date, through_date date) RETURNS void AS $$
DECLARE m date := date_trunc('month', from_date)::date;
BEGIN
  WHILE m <= through_date LOOP
    PERFORM audit_ensure_month(m);
    m := (m + interval '1 month')::date;
  END LOOP;
END $$ LANGUAGE plpgsql;

SELECT audit_ensure_months(
  COALESCE((SELECT min(occurred_at) FROM audit_events_before_months), now())::date,
  (now() + interval '3 months')::date);

-- 4. Copy every event unchanged, then remove the old single table.
INSERT INTO audit_events (seq, occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash, chain_key)
SELECT seq, occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash, chain_key
  FROM audit_events_before_months ORDER BY seq;
DO $$
BEGIN
  IF (SELECT count(*) FROM audit_events) <> (SELECT count(*) FROM audit_events_before_months) THEN
    RAISE EXCEPTION 'activity log copy is incomplete; nothing was changed';
  END IF;
END $$;
DROP TABLE audit_events_before_months;

-- 5. Indexes and protections on the new log.
CREATE INDEX audit_business_idx ON audit_events(business_id, seq);
CREATE INDEX audit_chain_idx ON audit_events(chain_key, seq) WHERE chain_key IS NOT NULL;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_block_change();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_block_change();
