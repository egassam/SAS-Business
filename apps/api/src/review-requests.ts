import type { ReviewRequestFacts } from "@sas/core";
import type { Db } from "./db.js";
import type { History } from "./retention-data.js";

/**
 * Review requests (owner, 2026-12-20): what decides whether a client is asked. Ids and dates only;
 * the wording and the email go through the automatic emails (kind "review").
 */

/** The business's own review link (Business page → Reviews), the button's address when none is saved. */
export async function pageReviewUrl(db: Pick<Db, "query">, businessId: string): Promise<string> {
  const page = (await db.query<{ page: { reviewUrl?: string } | null }>("SELECT page FROM businesses WHERE id = $1", [businessId])).rows[0]?.page;
  const url = (page?.reviewUrl ?? "").trim();
  return /^https?:\/\/[^\s<>"]+$/i.test(url) ? url : "";
}

/** Each client's facts for a review request, today in the business's time zone. */
export async function reviewFacts(
  db: Pick<Db, "query">,
  businessId: string,
  tz: string,
  today: string,
  clients: Array<{ id: string; review_requests_off: boolean }>,
  histories: Map<string, History>,
): Promise<Map<string, ReviewRequestFacts>> {
  const ids = clients.map((c) => c.id);
  const out = new Map<string, ReviewRequestFacts>();
  if (!ids.length) return out;
  const missed = new Map(
    (
      await db.query<{ client_id: string; d: string }>(
        "SELECT client_id, MAX(visit_date) AS d FROM visit_outcomes WHERE business_id = $1 AND client_id = ANY($2) AND visit_date <= $3 GROUP BY client_id",
        [businessId, ids, today],
      )
    ).rows.map((r) => [r.client_id, r.d]),
  );
  const owing = new Set(
    (
      await db.query<{ id: string }>(
        `SELECT c.id FROM clients c WHERE c.business_id = $1 AND c.id = ANY($2) AND (
           EXISTS (SELECT 1 FROM visit_outcomes o WHERE o.client_id = c.id AND o.fee_status = 'owed')
           OR EXISTS (SELECT 1 FROM invoices i WHERE i.client_id = c.id AND i.state = 'sent'
                        AND i.total_cents > COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)))`,
        [businessId, ids],
      )
    ).rows.map((r) => r.id),
  );
  const sent = (
    await db.query<{ client_id: string; kind: string; d: string }>(
      `SELECT client_id, kind, to_char(MAX(sent_at) AT TIME ZONE $3, 'YYYY-MM-DD') AS d FROM auto_email_log
        WHERE business_id = $1 AND client_id = ANY($2) AND status = 'sent' AND kind IN ('review', 'first_visit') GROUP BY client_id, kind`,
      [businessId, ids, tz],
    )
  ).rows;
  for (const c of clients) {
    const visits = (histories.get(c.id)?.visits ?? []).filter((d) => d <= today).sort();
    out.set(c.id, {
      lastVisit: visits.at(-1) ?? null,
      lastMissed: missed.get(c.id) ?? null,
      owesMoney: owing.has(c.id),
      off: c.review_requests_off,
      lastAsked: sent.find((s) => s.client_id === c.id && s.kind === "review")?.d ?? null,
      thankYouSent: sent.find((s) => s.client_id === c.id && s.kind === "first_visit")?.d ?? null,
    });
  }
  return out;
}
