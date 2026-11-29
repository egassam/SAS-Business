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

const GENESIS = "0".repeat(64);

/** JSON with sorted keys, so the hash does not depend on how Postgres stores jsonb. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

/** Appends an event to the hash-chained, append-only audit log. */
export async function recordAudit(db: Db, e: AuditEvent): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Serialize writers so each event links to the one before it.
    await client.query("SELECT pg_advisory_xact_lock(777001)");
    const last = await client.query<{ hash: string }>("SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1");
    const prevHash = last.rows[0]?.hash ?? GENESIS;
    const occurredAt = new Date().toISOString();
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
    const hash = sha256(prevHash + canonical(body));
    await client.query(
      `INSERT INTO audit_events (occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [occurredAt, body.actorUserId, body.businessId, body.action, body.resourceType, body.resourceId, body.outcome, body.ip, body.metadata, prevHash, hash],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Recomputes the chain. Returns the first broken sequence number, or null if intact. */
export async function verifyAuditChain(db: Db): Promise<number | null> {
  const { rows } = await db.query(
    "SELECT seq, occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash FROM audit_events ORDER BY seq",
  );
  let prev = GENESIS;
  for (const r of rows) {
    const body = {
      occurredAt: new Date(r.occurred_at).toISOString(),
      actorUserId: r.actor_user_id,
      businessId: r.business_id,
      action: r.action,
      resourceType: r.resource_type,
      resourceId: r.resource_id,
      outcome: r.outcome,
      ip: r.ip,
      metadata: r.metadata,
    };
    if (r.prev_hash !== prev || sha256(prev + canonical(body)) !== r.hash) return Number(r.seq);
    prev = r.hash;
  }
  return null;
}
