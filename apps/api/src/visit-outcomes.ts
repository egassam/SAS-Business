import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { keepDeposit, refundDeposit } from "./deposits.js";
import { HttpError } from "./auth.js";
import { inTransaction } from "./routes/scheduling.js";
import type { StripeApi } from "./stripe.js";

/** No-shows and missed lessons: the fee, and what happens to an online deposit. */
type Row = { id: string; client_id: string; service_id: string | null };
type Deps = { db: Db; crypto: FieldCrypto; stripe: StripeApi };

/** What this client pays for this visit's service (their own price when they have one). */
export async function visitPrice(db: Pick<Db, "query">, businessId: string, row: { service_id: string | null; client_id: string }): Promise<number> {
  if (!row.service_id) return 0;
  const r = await db.query<{ p: number | null }>(
    `SELECT COALESCE(cp.price_cents, s.price_cents) AS p FROM services s
       LEFT JOIN client_prices cp ON cp.client_id = $2 AND cp.item_kind = 'service' AND cp.item_id = s.id
      WHERE s.id = $1 AND s.business_id = $3`,
    [row.service_id, row.client_id, businessId],
  );
  return r.rows[0]?.p ?? 0;
}

/** Marks the visit missed. Charged: the fee is owed and an online deposit is kept toward it. Not charged: the deposit goes back to the card. */
export async function markMissed({ db, crypto, stripe }: Deps, v: { businessId: string; userId: string; row: Row; day: string; today: string; feeCents: number; charge: boolean }): Promise<{ kept: number; refunded: number | null }> {
  const at = { appointmentId: v.row.id, visitDate: v.day, userId: v.userId, today: v.today };
  const kept = await inTransaction(db, async (c) => {
    await c.query(
      `INSERT INTO visit_outcomes (business_id, appointment_id, client_id, visit_date, kind, created_by, fee_cents, fee_status)
       VALUES ($1,$2,$3,$4,'no_show',$5,$6,CASE WHEN $6 > 0 THEN 'owed' ELSE 'none' END)
       ON CONFLICT (appointment_id, visit_date) DO UPDATE SET kind = 'no_show', created_by = EXCLUDED.created_by, created_at = now()`,
      [v.businessId, v.row.id, v.row.client_id, v.day, v.userId, v.feeCents],
    );
    return v.charge ? keepDeposit(c, crypto, { businessId: v.businessId, ...at, reason: "no_show" }) : 0;
  });
  return { kept, refunded: v.charge ? 0 : await refundDeposit(db, crypto, stripe, at) };
}

/** Takes the mark off again, unless money already changed hands for it. */
export async function unmarkMissed(db: Pick<Db, "query">, appointmentId: string, day: string): Promise<void> {
  const keptSale = (
    await db.query<{ receipt_number: number }>(
      "SELECT s.receipt_number FROM booking_deposits d JOIN sales s ON s.id = d.sale_id WHERE d.appointment_id = $1 AND d.visit_date = $2 AND d.status = 'kept'",
      [appointmentId, day],
    )
  ).rows[0];
  if (keptSale) throw new HttpError(409, "deposit_kept", `The online deposit was kept for this no-show (receipt #${keptSale.receipt_number}). Refund that receipt first, then take the mark off.`);
  // A paid fee stays on record: refund the sale first if the client should not have paid.
  const o = (await db.query<{ fee_status: string }>("SELECT fee_status FROM visit_outcomes WHERE appointment_id = $1 AND visit_date = $2 AND kind = 'no_show'", [appointmentId, day])).rows[0];
  if (o?.fee_status === "paid") throw new HttpError(409, "fee_paid", "The no-show fee was already paid. Refund it at checkout first, then take the mark off.");
  if (o?.fee_status === "invoiced") throw new HttpError(409, "fee_invoiced", "The no-show fee is on an invoice. Take it off the invoice (or void the invoice) first, then take the mark off.");
  await db.query("DELETE FROM visit_outcomes WHERE appointment_id = $1 AND visit_date = $2 AND kind = 'no_show'", [appointmentId, day]);
}
