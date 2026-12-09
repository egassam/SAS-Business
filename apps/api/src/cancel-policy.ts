import { cancelPolicyLines } from "@sas/core";
import type { Db } from "./db.js";

/** A business's cancellation policy, as sentences, from its fee settings and the owner's note. */
export async function cancelPolicyFor(db: Db, businessId: string): Promise<string[]> {
  const b = (
    await db.query<{ late_cancel_hours: number; late_cancel_fee_cents: number; late_cancel_full_price: boolean; no_show_fee_cents: number; no_show_full_price: boolean; cancel_policy_note: string | null }>(
      "SELECT late_cancel_hours, late_cancel_fee_cents, late_cancel_full_price, no_show_fee_cents, no_show_full_price, cancel_policy_note FROM businesses WHERE id = $1",
      [businessId],
    )
  ).rows[0];
  if (!b) return [];
  return cancelPolicyLines({ lateHours: b.late_cancel_hours, lateFeeCents: b.late_cancel_fee_cents, lateFullPrice: b.late_cancel_full_price, noShowFeeCents: b.no_show_fee_cents, noShowFullPrice: b.no_show_full_price, note: b.cancel_policy_note });
}
