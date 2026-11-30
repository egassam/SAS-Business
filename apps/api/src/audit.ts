import { sha256 } from "./crypto.js";
import type { Db } from "./db.js";

export interface AuditEvent {
  action: string;
  outcome: "success" | "denied" | "failure";
  actorUserId?: string | null;
  businessId?: string | null;
  resourceType?: string;
  resourceId?: string;
  ip?: string;
  /** Ids, counts and action names only. Never PHI. */
  metadata?: Record<string, string | number | boolean | null>;
}

export const GENESIS = "0".repeat(64);

/** JSON with sorted keys, so the hash does not depend on how Postgres stores jsonb. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

/** The chain an event belongs to: its business, or the shared account chain (sign-in and the like). */
export function chainKeyFor(businessId: string | null | undefined): string {
  return businessId ? `b:${businessId}` : "account";
}

/**
 * Appends an event to the hash-chained, append-only audit log. Each business has
 * its own chain, so writers only wait for others in the same business. The chain
 * key is part of the hashed body, so an event cannot be moved to another chain.
 * The log is split by month; if an event arrives for a month with no table yet
 * (the upkeep job normally creates them months ahead), the month is created and
 * the write is tried once more.
 */
export async function recordAudit(db: Db, e: AuditEvent): Promise<void> {
  try {
    await appendAudit(db, e);
  } catch (err) {
    if (!isMissingMonth(err)) throw err;
    await db.query("SELECT audit_ensure_month(now()::date)");
    await appendAudit(db, e);
  }
}

/** PostgreSQL's error when a row fits no month table. */
function isMissingMonth(err: unknown): boolean {
  return (err as { code?: string }).code === "23514" && /no partition/i.test(String((err as Error).message));
}

async function appendAudit(db: Db, e: AuditEvent): Promise<void> {
  const chainKey = chainKeyFor(e.businessId);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Serialize writers of this chain only, so each event links to the one before it.
    await client.query("SELECT pg_advisory_xact_lock(777001, hashtext($1))", [chainKey]);
    const last = await client.query<{ last_hash: string }>("SELECT last_hash FROM audit_chain_heads WHERE chain_key = $1", [chainKey]);
    const prevHash = last.rows[0]?.last_hash ?? GENESIS;
    // The database clock (read while holding the chain's lock), so a chain's events
    // are in time order even when copies of the app have slightly different clocks.
    // That keeps each month's part of a chain whole for archiving.
    const clock = await client.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    const occurredAt = clock.rows[0]!.now.toISOString();
    const body = {
      occurredAt,
      actorUserId: e.actorUserId ?? null,
      businessId: e.businessId ?? null,
      action: e.action,
      resourceType: e.resourceType ?? null,
      resourceId: e.resourceId ?? null,
      outcome: e.outcome,
      ip: e.ip ?? null,
      metadata: e.metadata ?? {},
    };
    const hash = sha256(prevHash + canonical({ ...body, chainKey }));
    const inserted = await client.query<{ seq: string }>(
      `INSERT INTO audit_events (occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash, chain_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING seq`,
      [occurredAt, body.actorUserId, body.businessId, body.action, body.resourceType, body.resourceId, body.outcome, body.ip, body.metadata, prevHash, hash, chainKey],
    );
    await client.query(
      `INSERT INTO audit_chain_heads (chain_key, last_seq, last_hash) VALUES ($1,$2,$3)
       ON CONFLICT (chain_key) DO UPDATE SET last_seq = EXCLUDED.last_seq, last_hash = EXCLUDED.last_hash`,
      [chainKey, inserted.rows[0]!.seq, hash],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** A stored audit row, as read from the database or an archive file. */
export interface AuditRow {
  seq: string | number;
  occurred_at: string | Date;
  actor_user_id: string | null;
  business_id: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  outcome: string;
  ip: string | null;
  metadata: Record<string, unknown>;
  prev_hash: string;
  hash: string;
  chain_key: string | null;
}

/** The key a row's chain is tracked under ("legacy" for events from before per-business chains). */
export function trackKey(row: Pick<AuditRow, "chain_key">): string {
  return row.chain_key ?? "legacy";
}

/** Whether a row's hash is right for the given previous hash, and the row sits in its business's chain. */
export function rowChecksOut(row: AuditRow, prev: string): boolean {
  if (row.chain_key !== null && row.chain_key !== chainKeyFor(row.business_id)) return false;
  const body = {
    occurredAt: new Date(row.occurred_at).toISOString(),
    actorUserId: row.actor_user_id,
    businessId: row.business_id,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    outcome: row.outcome,
    ip: row.ip,
    metadata: row.metadata,
  };
  const hashed = row.chain_key === null ? canonical(body) : canonical({ ...body, chainKey: row.chain_key });
  return row.prev_hash === prev && sha256(prev + hashed) === row.hash;
}

/** Where each chain's archived part ends: the last hash per chain over every archived month. */
export async function archivedChainEnds(db: Pick<Db, "query">): Promise<Map<string, string>> {
  const { rows } = await db.query<{ chain_key: string; last_hash: string }>(
    "SELECT DISTINCT ON (chain_key) chain_key, last_hash FROM audit_archive_marks ORDER BY chain_key, last_seq DESC",
  );
  return new Map(rows.map((r) => [r.chain_key, r.last_hash]));
}

const AUDIT_COLUMNS = "seq, occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash, chain_key";
export { AUDIT_COLUMNS };

/**
 * Recomputes every chain: the original single chain (events from before per-business
 * chains, chain_key NULL) and each business's and the account chain. Chains start
 * where their archived months ended (or at the beginning). Returns the first broken
 * sequence number, or null if all are intact.
 */
export async function verifyAuditChain(db: Pick<Db, "query">): Promise<number | null> {
  const { rows } = await db.query<AuditRow>(`SELECT ${AUDIT_COLUMNS} FROM audit_events ORDER BY seq`);
  const prevByChain = await archivedChainEnds(db);
  const lastSeqByChain = new Map<string, number>();
  for (const r of rows) {
    const key = trackKey(r);
    if (!rowChecksOut(r, prevByChain.get(key) ?? GENESIS)) return Number(r.seq);
    prevByChain.set(key, r.hash);
    lastSeqByChain.set(key, Number(r.seq));
  }
  // The remembered last event of each chain must be the real last event, so a
  // chain's newest events cannot quietly go missing.
  const heads = (await db.query<{ chain_key: string; last_seq: string; last_hash: string }>("SELECT chain_key, last_seq, last_hash FROM audit_chain_heads")).rows;
  for (const h of heads) {
    if (prevByChain.get(h.chain_key) !== h.last_hash) return Number(h.last_seq);
  }
  for (const [key, seq] of lastSeqByChain) {
    if (key !== "legacy" && !heads.some((h) => h.chain_key === key)) return seq;
  }
  return null;
}
