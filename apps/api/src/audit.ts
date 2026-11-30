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
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

/** The chain an event belongs to: its business, or the shared account chain (sign-in and the like). */
function chainKeyFor(businessId: string | null | undefined): string {
  return businessId ? `b:${businessId}` : "account";
}

/**
 * Appends an event to the hash-chained, append-only audit log. Each business has
 * its own chain, so writers only wait for others in the same business. The chain
 * key is part of the hashed body, so an event cannot be moved to another chain.
 */
export async function recordAudit(db: Db, e: AuditEvent): Promise<void> {
  const chainKey = chainKeyFor(e.businessId);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Serialize writers of this chain only, so each event links to the one before it.
    await client.query("SELECT pg_advisory_xact_lock(777001, hashtext($1))", [chainKey]);
    const last = await client.query<{ hash: string }>("SELECT hash FROM audit_events WHERE chain_key = $1 ORDER BY seq DESC LIMIT 1", [chainKey]);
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
    const hash = sha256(prevHash + canonical({ ...body, chainKey }));
    await client.query(
      `INSERT INTO audit_events (occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash, chain_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [occurredAt, body.actorUserId, body.businessId, body.action, body.resourceType, body.resourceId, body.outcome, body.ip, body.metadata, prevHash, hash, chainKey],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Recomputes every chain: the original single chain (events from before per-business
 * chains, chain_key NULL) and each business's and the account chain. Returns the
 * first broken sequence number, or null if all are intact.
 */
export async function verifyAuditChain(db: Db): Promise<number | null> {
  const { rows } = await db.query(
    "SELECT seq, occurred_at, actor_user_id, business_id, action, resource_type, resource_id, outcome, ip, metadata, prev_hash, hash, chain_key FROM audit_events ORDER BY seq",
  );
  const prevByChain = new Map<string, string>();
  for (const r of rows) {
    const key: string | null = r.chain_key;
    // An event must sit in the chain its business calls for.
    if (key !== null && key !== chainKeyFor(r.business_id)) return Number(r.seq);
    const prev = prevByChain.get(key ?? "") ?? GENESIS;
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
    const hashed = key === null ? canonical(body) : canonical({ ...body, chainKey: key });
    if (r.prev_hash !== prev || sha256(prev + hashed) !== r.hash) return Number(r.seq);
    prevByChain.set(key ?? "", r.hash);
  }
  return null;
}
