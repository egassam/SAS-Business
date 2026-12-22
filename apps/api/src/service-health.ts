import type { Db } from "./db.js";

/**
 * When a service stops working (review idea 21): each call to Stripe, and each email through a business's own
 * mailbox, says whether it went. A few failures in a row show a notice in the app; the next success takes it away.
 */
export type WatchedService = "cards" | "email";

const FAILS_TO_SHOW = 3;
/** Failures further apart than this don't add up. */
const GAP: Record<WatchedService, string> = { cards: "15 minutes", email: "24 hours" };

export async function noteService(db: Pick<Db, "query">, service: WatchedService, businessId: string | null, ok: boolean): Promise<void> {
  if (ok) {
    await db.query("DELETE FROM service_failures WHERE service = $1 AND business_id IS NOT DISTINCT FROM $2::uuid", [service, businessId]);
    return;
  }
  await db.query(
    `INSERT INTO service_failures AS f (service, business_id) VALUES ($1, $2)
     ON CONFLICT (service, COALESCE(business_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO UPDATE SET
       fails = CASE WHEN f.last_failed_at < now() - $3::interval THEN 1 ELSE f.fails + 1 END,
       first_failed_at = CASE WHEN f.last_failed_at < now() - $3::interval THEN now() ELSE f.first_failed_at END,
       last_failed_at = now()`,
    [service, businessId, GAP[service]],
  );
}

/** For stripeApi: never waits on it, and a problem writing it down never touches a payment. */
export const watchStripe = (db: Pick<Db, "query">) => (ok: boolean) => void noteService(db, "cards", null, ok).catch(() => undefined);

/** What isn't working for this business right now. */
export async function servicesDown(db: Pick<Db, "query">, businessId: string): Promise<Array<{ service: WatchedService; since: string }>> {
  const rows = (
    await db.query<{ service: WatchedService; first_failed_at: Date }>(
      `SELECT f.service, f.first_failed_at FROM service_failures f JOIN businesses b ON b.id = $1
        WHERE f.fails >= $2
          AND ((f.service = 'cards' AND f.business_id IS NULL AND b.stripe_secret_enc IS NOT NULL AND f.last_failed_at > now() - interval '15 minutes')
            OR (f.service = 'email' AND f.business_id = b.id AND b.smtp_host IS NOT NULL AND f.last_failed_at > now() - interval '24 hours'))
        ORDER BY f.service`,
      [businessId, FAILS_TO_SHOW],
    )
  ).rows;
  return rows.map((r) => ({ service: r.service, since: new Date(r.first_failed_at).toISOString() }));
}
