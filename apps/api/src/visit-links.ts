import { clientMayChange, zonedToUtc } from "@sas/core";
import { recordAudit } from "./audit.js";
import { randomToken, sha256 } from "./crypto.js";
import type { Db } from "./db.js";
import { publicBase } from "./intake-links.js";

/**
 * The private "cancel or change" link in a client's confirmation and reminder
 * emails. One link per visit (appointment + date); a newer one replaces the older.
 * The token goes after "#" in the address (never sent to the server in a URL or
 * kept in logs); only its SHA-256 is stored.
 */

/** When a visit starts, as a timestamp, in the business's time zone. */
export function visitStartsAt(date: string, minute: number, timezone: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, Math.floor(minute / 60), minute % 60, 0, timezone);
}

/** A little room so a link is never emailed moments before it would stop working. */
const MIN_USEFUL_MS = 30 * 60_000;

/** Whether a change link could go in an email for this visit (so a reply can look the same without making one). */
export async function changeLinkPossible(db: Db, opts: { businessId: string; visitDate: string; startMinute: number; timezone: string; publicUrl?: string; now?: number }): Promise<boolean> {
  if (!clientMayChange(visitStartsAt(opts.visitDate, opts.startMinute, opts.timezone), (opts.now ?? Date.now()) + MIN_USEFUL_MS)) return false;
  return (await publicBase(db, opts.businessId, opts.publicUrl)) !== null;
}

/**
 * Makes the link for an email, or returns null when there is no address clients can
 * open, or the visit is already within 24 hours (the email then just says to call).
 */
export async function emailChangeLink(
  db: Db,
  opts: { businessId: string; appointmentId: string; visitDate: string; startMinute: number; timezone: string; publicUrl?: string; now?: number },
): Promise<string | null> {
  const now = opts.now ?? Date.now();
  const startsAt = visitStartsAt(opts.visitDate, opts.startMinute, opts.timezone);
  if (!clientMayChange(startsAt, now + MIN_USEFUL_MS)) return null;
  const base = await publicBase(db, opts.businessId, opts.publicUrl);
  if (!base) return null;
  return `${base}/visit#${await newVisitToken(db, { ...opts, startsAt })}`;
}

/** Makes a visit's change-or-cancel token (the newest one is the only one that works). */
export async function newVisitToken(db: Db, opts: { businessId: string; appointmentId: string; visitDate: string; startsAt: number; source?: string }): Promise<string> {
  const token = randomToken(32);
  // Only the newest link for a visit works.
  await db.query("UPDATE visit_links SET expires_at = now() WHERE appointment_id = $1 AND visit_date = $2 AND used_at IS NULL AND expires_at > now()", [
    opts.appointmentId, opts.visitDate,
  ]);
  const id = (
    await db.query<{ id: string }>(
      "INSERT INTO visit_links (business_id, appointment_id, visit_date, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [opts.businessId, opts.appointmentId, opts.visitDate, sha256(token), new Date(opts.startsAt)],
    )
  ).rows[0]!.id;
  await recordAudit(db, {
    action: "visit_link.create", outcome: "success", businessId: opts.businessId, resourceType: "visit_link", resourceId: id,
    metadata: { appointmentId: opts.appointmentId, ...(opts.source ? { source: opts.source } : {}) },
  });
  return token;
}
