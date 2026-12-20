import type { PoolClient } from "pg";
import { HttpError } from "./auth.js";
import type { Db } from "./db.js";

/**
 * Who may see a client's information. Each provider sees only their own clients
 * (they added them, the client booked with them, or they imported them) and
 * clients who agreed to share with them, or with every provider in the business.
 * The rule is the same for every role, the owner included. In an emergency a provider
 * can open another provider's client for a few hours (`emergency_access`, see
 * routes/emergency.ts), reviewed afterwards by an owner or admin. A client someone cannot
 * see answers as if it did not exist (404), so ids cannot be probed.
 */

type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

/** SQL: the client row `alias` is visible to the user in parameter `$n`. */
export function visibleSql(alias: string, n: number): string {
  return `(${fullSql(alias, n)} OR ${frontDeskSql(alias, n)})`;
}

/**
 * SQL: the user sees the client's whole record (their provider, shared with them, or
 * emergency access they opened that has not ended or run out).
 */
export function fullSql(alias: string, n: number): string {
  return `(${alias}.share_all OR EXISTS (SELECT 1 FROM client_access ca WHERE ca.client_id = ${alias}.id AND ca.user_id = $${n} AND ca.revoked_at IS NULL) OR ${emergencySql(alias, n)})`;
}

/** SQL: the user has open emergency (break-glass) access to the client. */
export function emergencySql(alias: string, n: number): string {
  return `EXISTS (SELECT 1 FROM emergency_access ea WHERE ea.client_id = ${alias}.id AND ea.user_id = $${n} AND ea.ended_at IS NULL AND ea.expires_at > now())`;
}

/** SQL: the user is front desk in the client's business and signed the confidentiality agreement (limited view). */
function frontDeskSql(alias: string, n: number): string {
  return `EXISTS (SELECT 1 FROM memberships fm WHERE fm.business_id = ${alias}.business_id AND fm.user_id = $${n} AND fm.role = 'front_desk' AND fm.agreement_signed_at IS NOT NULL)`;
}

/**
 * Throws "not found" unless the user sees the client's whole record. For clinical
 * information (SOAP notes, form answers, health history), which the front desk never sees.
 */
export async function requireFullClient(db: Q, m: { businessId: string; userId: string }, clientId: string | null | undefined): Promise<void> {
  if (!clientId || !/^[0-9a-f-]{36}$/i.test(clientId)) throw new HttpError(404, "not_found");
  const { rowCount } = await db.query(`SELECT 1 FROM clients c WHERE c.id = $1 AND c.business_id = $2 AND ${fullSql("c", 3)}`, [clientId, m.businessId, m.userId]);
  if (!rowCount) throw new HttpError(404, "not_found");
}

/** Whether the user sees the client's whole record (not only the front desk's limited view). */
export async function seesFullClient(db: Q, businessId: string, userId: string, clientId: string): Promise<boolean> {
  const { rowCount } = await db.query(`SELECT 1 FROM clients c WHERE c.id = $1 AND c.business_id = $2 AND ${fullSql("c", 3)}`, [clientId, businessId, userId]);
  return (rowCount ?? 0) > 0;
}

export async function canSeeClient(db: Q, businessId: string, userId: string, clientId: string): Promise<boolean> {
  const { rowCount } = await db.query(`SELECT 1 FROM clients c WHERE c.id = $1 AND c.business_id = $2 AND ${visibleSql("c", 3)}`, [clientId, businessId, userId]);
  return (rowCount ?? 0) > 0;
}

/** Throws "not found" unless the user may see the client. */
export async function requireClient(db: Q, m: { businessId: string; userId: string }, clientId: string | null | undefined): Promise<void> {
  if (!clientId || !/^[0-9a-f-]{36}$/i.test(clientId) || !(await canSeeClient(db, m.businessId, m.userId, clientId))) throw new HttpError(404, "not_found");
}

/** The ids of the clients this user may see (for marking lists). */
export async function visibleClientIds(db: Q, businessId: string, userId: string): Promise<Set<string>> {
  const { rows } = await db.query<{ id: string }>(`SELECT c.id FROM clients c WHERE c.business_id = $1 AND ${visibleSql("c", 2)}`, [businessId, userId]);
  return new Set(rows.map((r) => r.id));
}

/** Makes the user one of the client's own providers (they added or booked the client). */
export async function grantProvider(db: Q, businessId: string, clientId: string, userId: string, source: "created" | "booking" | "import", grantedBy: string | null): Promise<void> {
  await db.query(
    `INSERT INTO client_access (client_id, user_id, business_id, kind, source, granted_by) VALUES ($1,$2,$3,'provider',$4,$5)
     ON CONFLICT (client_id, user_id) DO UPDATE SET kind = 'provider', revoked_at = NULL, revoked_by = NULL`,
    [clientId, userId, businessId, source, grantedBy],
  );
}

/** Whether the user is one of the client's own providers (who may record the client's sharing choices). */
export async function isClientsProvider(db: Q, clientId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM client_access WHERE client_id = $1 AND user_id = $2 AND kind = 'provider' AND revoked_at IS NULL", [clientId, userId]);
  return (rowCount ?? 0) > 0;
}

/** The name shown for a client someone cannot see. */
export const HIDDEN_CLIENT = "Another provider's client";

/** The person's open emergency access to this client (the client screen shows it, with when it ends), if any. */
export async function openEmergencyAccess(db: Q, businessId: string, userId: string, clientId: string): Promise<{ id: string; expiresAt: string } | null> {
  const r = (
    await db.query("SELECT id, expires_at FROM emergency_access WHERE business_id = $1 AND user_id = $2 AND client_id = $3 AND ended_at IS NULL AND expires_at > now() ORDER BY started_at LIMIT 1", [
      businessId, userId, clientId,
    ])
  ).rows[0];
  return r ? { id: r.id as string, expiresAt: new Date(r.expires_at).toISOString() } : null;
}
