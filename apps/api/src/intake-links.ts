import { healthHistoryDue, type IntakeKind } from "@sas/core";
import { recordAudit } from "./audit.js";
import { billsInsurance } from "./claim-start.js";
import { randomToken, sha256 } from "./crypto.js";
import type { Db } from "./db.js";
import { visitKinds } from "./training.js";

/**
 * The forms link that goes in booking confirmations and reminders when a client
 * still needs forms. Each email gets a fresh single-use link; older links made
 * this way for the same client stop working, so only one is ever live.
 */

/**
 * Forms a client still needs for a visit on `visitDate`. Personal training: the training form, every 12 months, and its consent once. Lashes,
 * brows, waxing and tanning: the beauty form with its consent, every 12 months (owner, 2026-12-24). Any other visit: consent once; health history, and insurance where it's billed, every 12 months. A client who comes for both gets
 * both (owner, 2026-12-23), whichever visit is being asked about, because only one emailed link works at a time.
 * With Intake forms off (More, Modules; off to begin with outside health care), only the training and beauty forms are asked for.
 */
export async function formsNeeded(db: Pick<Db, "query">, businessId: string, clientId: string, visitDate: string): Promise<IntakeKind[]> {
  const rows = (
    await db.query<{ kind: IntakeKind; signed_date: string }>(
      "SELECT kind, max(signed_date) AS signed_date FROM intake_forms WHERE business_id = $1 AND client_id = $2 GROUP BY kind",
      [businessId, clientId],
    )
  ).rows;
  const latest = (k: IntakeKind) => rows.find((r) => r.kind === k)?.signed_date ?? null;
  const { d: today, health } = (await db.query<{ d: string; health: boolean }>("SELECT (now() AT TIME ZONE timezone)::date::text AS d, NOT 'intake' = ANY(menu_off) AS health FROM businesses WHERE id = $1", [businessId])).rows[0]!;
  const kinds = await visitKinds(db, businessId, clientId, today < visitDate ? today : visitDate);
  const training = kinds.training && healthHistoryDue(latest("training"), visitDate) ? ["training" as const] : [];
  const trainingConsent = kinds.training && !latest("training_consent") ? ["training_consent" as const] : [];
  const beauty = kinds.beauty && healthHistoryDue(latest("beauty"), visitDate) ? ["beauty" as const] : [];
  if (!kinds.other || !health) return [...training, ...beauty, ...trainingConsent];
  return [...(healthHistoryDue(latest("health_history"), visitDate) ? ["health_history" as const] : []), ...training, ...beauty, ...(latest("consent") ? [] : ["consent" as const]), ...trainingConsent, ...(healthHistoryDue(latest("insurance"), visitDate) && (await billsInsurance(db, businessId)) ? ["insurance" as const] : [])];
}

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
/** Private network addresses (a "*.ts.net" name or 100.64.0.0/10) that clients can't open: never put in emails. */
const PRIVATE_REMOTE = (host: string) => {
  if (/\.ts\.net$/i.test(host)) return true;
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(host);
  return m !== null && Number(m[1]) >= 64 && Number(m[1]) <= 127;
};

/** "http(s)://host[:port]" if `value` is a web address clients could open (not this computer only), else null. */
export function clientReachableOrigin(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    if (!["http:", "https:"].includes(u.protocol) || LOCAL.test(u.hostname) || PRIVATE_REMOTE(u.hostname)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

const remembered = new Map<string, string>();

/**
 * Without PUBLIC_URL (development and tests): remembers where signed-in staff use the app from,
 * so emailed links point somewhere clients can open. Online, PUBLIC_URL is used instead. Only called
 * for signed-in members' successful requests, never from public pages, so nobody
 * outside the business can change the address that goes into emails.
 */
export async function rememberPublicBase(db: Pick<Db, "query">, businessId: string, origin: string | undefined): Promise<void> {
  const base = clientReachableOrigin(origin);
  if (!base || remembered.get(businessId) === base) return;
  await db.query("UPDATE businesses SET public_base_url = $2 WHERE id = $1 AND public_base_url IS DISTINCT FROM $2", [businessId, base]);
  remembered.set(businessId, base);
}

/** The address for links in emails: the hosted PUBLIC_URL, else the one learned from staff. */
export async function publicBase(db: Pick<Db, "query">, businessId: string, publicUrl?: string): Promise<string | null> {
  if (publicUrl) return clientReachableOrigin(publicUrl) ?? new URL(publicUrl).origin;
  const row = (await db.query<{ public_base_url: string | null }>("SELECT public_base_url FROM businesses WHERE id = $1", [businessId])).rows[0];
  return row?.public_base_url ?? null;
}

/**
 * Makes the forms link for an email, or returns null when the business turned this
 * off, the client needs no forms for the visit, or there is no address clients can open.
 * The link works until the later of the business's link days and two days after the visit.
 */
export async function emailFormsLink(
  db: Db,
  opts: { businessId: string; clientId: string; visitDate: string; source: "booking" | "reminder"; publicUrl?: string },
): Promise<string | null> {
  const b = (await db.query<{ intake_link_in_emails: boolean; intake_link_days: number }>("SELECT intake_link_in_emails, intake_link_days FROM businesses WHERE id = $1", [opts.businessId])).rows[0];
  if (!b?.intake_link_in_emails) return null;
  const kinds = await formsNeeded(db, opts.businessId, opts.clientId, opts.visitDate);
  if (!kinds.length) return null;
  const base = await publicBase(db, opts.businessId, opts.publicUrl);
  if (!base) return null;
  const token = randomToken(32);
  const client = await db.connect();
  let id: string;
  try {
    await client.query("BEGIN");
    // Only one automatic link per client is live at a time.
    await client.query(
      "UPDATE intake_requests SET expires_at = now() WHERE business_id = $1 AND client_id = $2 AND source <> 'staff' AND completed_at IS NULL AND expires_at > now()",
      [opts.businessId, opts.clientId],
    );
    id = (
      await client.query<{ id: string }>(
        `INSERT INTO intake_requests (business_id, client_id, kinds, token_hash, mode, expires_at, source)
         VALUES ($1, $2, $3, $4, 'link', GREATEST(now() + $5 * interval '1 day', ($6::date + 2)::timestamptz), $7) RETURNING id`,
        [opts.businessId, opts.clientId, kinds, sha256(token), b.intake_link_days, opts.visitDate, opts.source],
      )
    ).rows[0]!.id;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await recordAudit(db, { action: "intake.request", outcome: "success", businessId: opts.businessId, resourceType: "intake_request", resourceId: id, metadata: { mode: "link", kinds: kinds.join(","), source: opts.source } });
  return `${base}/intake#${token}`;
}
