import type { PoolClient } from "pg";
import { loyaltyEarned } from "@sas/core";
import { lockCredit } from "./credit.js";
import type { FieldCrypto } from "./crypto.js";
import { syncCredit } from "./ledger.js";

type Q = Pick<PoolClient, "query">;

export interface GrantedReward {
  clientId: string;
  kind: "loyalty" | "referral";
  cents: number;
}

/**
 * Rewards earned by a visit's checkout, paid as account credit (inside the sale's
 * transaction): the loyalty reward on every Nth visit, and the referral reward for
 * whoever referred this client, at their first visit. Each reward is given once.
 */
export async function grantRewards(
  q: Q,
  crypto: FieldCrypto,
  v: { businessId: string; clientId: string | null; saleId: string; date: string; userId: string; isVisit: boolean },
): Promise<GrantedReward[]> {
  if (!v.clientId || !v.isVisit) return [];
  const s = (
    await q.query<{ loyalty_visits: number | null; loyalty_credit_cents: number | null; referral_credit_cents: number | null }>(
      "SELECT loyalty_visits, loyalty_credit_cents, referral_credit_cents FROM businesses WHERE id = $1",
      [v.businessId],
    )
  ).rows[0]!;
  if (!s.loyalty_visits && !s.referral_credit_cents) return [];
  const visits = Number(
    (
      await q.query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM sales s WHERE s.business_id = $1 AND s.client_id = $2
            AND (s.appointment_id IS NOT NULL OR EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND l.kind = 'service'))`,
        [v.businessId, v.clientId],
      )
    ).rows[0]!.n,
  );
  const out: GrantedReward[] = [];
  const give = async (clientId: string, kind: GrantedReward["kind"], occasion: string, cents: number, note: string) => {
    if ((await q.query("SELECT 1 FROM client_rewards WHERE client_id = $1 AND kind = $2 AND occasion = $3", [clientId, kind, occasion])).rowCount) return;
    await lockCredit(q, clientId);
    const entry = (
      await q.query<{ id: string }>(
        "INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, sale_id, note_enc, created_by) VALUES ($1,$2,$3,'reward',$4,$5,$6,$7) RETURNING id",
        [v.businessId, clientId, v.date, cents, v.saleId, crypto.encrypt(note), v.userId],
      )
    ).rows[0]!;
    await syncCredit(q, v.businessId, entry.id, v.userId);
    await q.query("INSERT INTO client_rewards (business_id, client_id, kind, occasion, sale_id, credit_entry_id) VALUES ($1,$2,$3,$4,$5,$6)", [
      v.businessId, clientId, kind, occasion, v.saleId, entry.id,
    ]);
    out.push({ clientId, kind, cents });
  };
  if (s.loyalty_credit_cents && loyaltyEarned(visits, s.loyalty_visits)) {
    await give(v.clientId, "loyalty", String(visits), s.loyalty_credit_cents, `Loyalty reward for visit ${visits}`);
  }
  if (visits === 1 && s.referral_credit_cents) {
    const ref = (
      await q.query<{ id: string }>(
        "SELECT r.id FROM clients c JOIN clients r ON r.id = c.referred_by WHERE c.id = $1 AND r.business_id = $2 AND r.archived_at IS NULL",
        [v.clientId, v.businessId],
      )
    ).rows[0];
    if (ref) await give(ref.id, "referral", v.clientId, s.referral_credit_cents, "Referral reward: someone they referred came in");
  }
  return out;
}
