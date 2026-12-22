import { HttpError } from "../auth.js";
import type { Db } from "../db.js";

/** Stops when the business used up today's AI requests (the coach, gift ideas, posts and workout drafts share one limit). */
export async function requireAiLeft(db: Pick<Db, "query">, businessId: string, limit: number, what = "AI"): Promise<void> {
  const used = await db.query<{ n: string }>(
    "SELECT count(*) AS n FROM audit_events WHERE business_id = $1 AND action IN ('ai.coach', 'ai.gift_ideas', 'ai.post_ideas', 'ai.program_draft') AND outcome = 'success' AND occurred_at > date_trunc('day', now())",
    [businessId],
  );
  if (Number(used.rows[0]!.n) >= limit) throw new HttpError(429, "ai_limit_reached", `Your business reached today's ${what} limit. It resets at midnight UTC.`);
}
