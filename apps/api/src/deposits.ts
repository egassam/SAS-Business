import type { PoolClient } from "pg";
import { lockCredit, useCredit } from "./credit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import type { StripeApi } from "./stripe.js";
import { syncCredit, syncSale } from "./ledger.js";

/**
 * Deposits for online booking (owner, 2026-12-14). A deposit is paid by card when the client
 * books online and sits on the client's account credit until the visit:
 *   cancelled before the policy window -> refunded to the card
 *   late cancellation or no-show       -> kept (it pays toward the fee; the rest of the fee stays owed)
 *   the visit happens                  -> taken off the price at checkout
 * No card surcharge is added to a deposit (it's a prepayment, not a sale).
 *
 * HIPAA: Stripe gets an amount and our ids only.
 */

type Q = Pick<PoolClient, "query">;

export interface DepositRow {
  id: string;
  business_id: string;
  client_id: string;
  appointment_id: string;
  visit_date: string;
  amount_cents: number;
  status: string;
  payment_intent_id: string | null;
}

/** The deposit a service asks for online: a dollar amount or a percent of the price, never more than the price. */
export function depositCents(svc: { price_cents: number; deposit_kind: string | null; deposit_value: number | null }): number {
  if (!svc.deposit_kind || !svc.deposit_value) return 0;
  const cents = svc.deposit_kind === "percent" ? Math.round((svc.price_cents * svc.deposit_value) / 100) : svc.deposit_value;
  return Math.max(0, Math.min(cents, svc.price_cents));
}

/** The paid deposit on one visit, if any (locked when asked). */
export async function paidDeposit(q: Q, appointmentId: string, visitDate: string, lock = false): Promise<DepositRow | null> {
  return (
    (
      await q.query<DepositRow>(
        `SELECT * FROM booking_deposits WHERE appointment_id = $1 AND visit_date = $2 AND status = 'paid'${lock ? " FOR UPDATE" : ""}`,
        [appointmentId, visitDate],
      )
    ).rows[0] ?? null
  );
}

/** A moved visit takes its deposit along. */
export async function moveDeposit(q: Q, from: { appointmentId: string; date: string }, to: { appointmentId: string; date: string }): Promise<void> {
  await q.query("UPDATE booking_deposits SET appointment_id = $3, visit_date = $4 WHERE appointment_id = $1 AND visit_date = $2 AND status = 'paid'", [
    from.appointmentId, from.date, to.appointmentId, to.date,
  ]);
}

/**
 * Keeps a deposit for a late cancellation or no-show (inside the caller's transaction): a
 * "Kept deposit" sale paid from the account credit, then the visit's fee is lowered by it.
 * Returns the cents kept (less than the deposit only if the credit was already spent).
 */
export async function keepDeposit(
  c: Q,
  crypto: FieldCrypto,
  v: { businessId: string; appointmentId: string; visitDate: string; userId: string; today: string; reason: "late_cancel" | "no_show" },
): Promise<number> {
  const dep = await paidDeposit(c, v.appointmentId, v.visitDate, true);
  if (!dep) return 0;
  const balance = await lockCredit(c, dep.client_id);
  const kept = Math.max(0, Math.min(dep.amount_cents, balance));
  let saleId: string | null = null;
  if (kept > 0) {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${v.businessId}`]);
    const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [v.businessId])).rows[0]!.n;
    saleId = (
      await c.query<{ id: string }>(
        `INSERT INTO sales (business_id, receipt_number, client_id, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
         VALUES ($1,$2,$3,$4,$5,0,0,0,0,0,$5,0,$6) RETURNING id`,
        [v.businessId, receipt, dep.client_id, v.today, kept, v.userId],
      )
    ).rows[0]!.id;
    const name = v.reason === "no_show" ? "Kept deposit (no-show)" : "Kept deposit (late cancellation)";
    await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,0,'custom',$2,$3,1,false)", [saleId, crypto.encrypt(name), kept]);
    await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents) VALUES ($1,'credit',$2)", [saleId, kept]);
    await useCredit(c, { businessId: v.businessId, clientId: dep.client_id, amountCents: kept, date: v.today, userId: v.userId, saleId });
    // The deposit pays toward the fee: only the rest is still owed.
    await c.query(
      `UPDATE visit_outcomes SET fee_cents = GREATEST(fee_cents - $3, 0), fee_status = CASE WHEN fee_cents - $3 <= 0 THEN 'none' ELSE fee_status END
        WHERE appointment_id = $1 AND visit_date = $2 AND fee_status = 'owed'`,
      [v.appointmentId, v.visitDate, kept],
    );
    await syncSale(c, crypto, v.businessId, saleId, v.userId);
  }
  await c.query("UPDATE booking_deposits SET status = 'kept', settled_cents = $2, sale_id = $3, settled_at = now() WHERE id = $1", [dep.id, kept, saleId]);
  return kept;
}

/**
 * Refunds a visit's paid deposit to the card (cancelled in time). Its own transaction; the
 * account credit goes back out as it does. Returns the cents refunded, or null when Stripe
 * couldn't (the deposit then stays on the client's account credit).
 */
export async function refundDeposit(db: Db, crypto: FieldCrypto, stripe: StripeApi, v: { appointmentId: string; visitDate: string; userId: string | null; today: string }): Promise<number | null> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const dep = await paidDeposit(c, v.appointmentId, v.visitDate, true);
    if (!dep) {
      await c.query("ROLLBACK");
      return 0;
    }
    const secret = (await c.query<{ s: string | null }>("SELECT stripe_secret_enc AS s FROM businesses WHERE id = $1", [dep.business_id])).rows[0]?.s;
    const balance = await lockCredit(c, dep.client_id);
    const back = Math.max(0, Math.min(dep.amount_cents, balance));
    if (back > 0) {
      if (!secret || !dep.payment_intent_id) throw new Error("no card to refund");
      const r = await stripe.refund(crypto.decrypt(secret), { paymentIntentId: dep.payment_intent_id, orderId: dep.id, amountCents: back, idempotencyKey: `deposit-refund-${dep.id}` });
      if (r.status === "failed" || r.status === "canceled") throw new Error("refund refused");
      const paidBack = await c.query<{ id: string }>(
        "INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, method, created_by) VALUES ($1,$2,$3,'paid_back',$4,'card_online',$5) RETURNING id",
        [dep.business_id, dep.client_id, v.today, -back, v.userId],
      );
      await syncCredit(c, dep.business_id, paidBack.rows[0]!.id, v.userId);
    }
    await c.query("UPDATE booking_deposits SET status = 'refunded', settled_cents = $2, settled_at = now() WHERE id = $1", [dep.id, back]);
    await c.query("COMMIT");
    return back;
  } catch {
    await c.query("ROLLBACK").catch(() => {});
    return null;
  } finally {
    c.release();
  }
}

/**
 * Records a deposit the card paid, exactly once: it goes on the client's account credit. Returns
 * "paid" the first time, "done" when it was already recorded, "cancelled" when the visit was let go
 * meanwhile (the caller refunds it).
 */
export async function recordDepositPaid(db: Db, depositId: string, intent: { id: string; amount?: number }, today: string): Promise<"paid" | "done" | "cancelled"> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const d = (await c.query<DepositRow & { cancelled: boolean }>(
      "SELECT d.*, a.cancelled_at IS NOT NULL AS cancelled FROM booking_deposits d JOIN appointments a ON a.id = d.appointment_id WHERE d.id = $1 FOR UPDATE OF d",
      [depositId],
    )).rows[0];
    if (!d) throw new Error("no such deposit");
    if (d.status !== "paying" && d.status !== "failed") {
      await c.query("ROLLBACK");
      return "done";
    }
    if (intent.id !== d.payment_intent_id || intent.amount !== d.amount_cents) throw new Error("payment does not match the deposit");
    await lockCredit(c, d.client_id);
    const entry = (
      await c.query<{ id: string }>(
        "INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, method) VALUES ($1,$2,$3,'received',$4,'card_online') RETURNING id",
        [d.business_id, d.client_id, today, d.amount_cents],
      )
    ).rows[0]!.id;
    await syncCredit(c, d.business_id, entry);
    await c.query("UPDATE booking_deposits SET status = 'paid', credit_entry_id = $2 WHERE id = $1", [d.id, entry]);
    await c.query("COMMIT");
    return d.cancelled ? "cancelled" : "paid";
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

/**
 * Lets go of times held for a deposit that was never paid (30 minutes), and records ones Stripe
 * did take while the page was closed. Run by the background jobs.
 */
export async function checkDepositHolds(db: Db, crypto: FieldCrypto, stripe: StripeApi): Promise<{ paid: number; released: number }> {
  const rows = (
    await db.query<DepositRow & { secret: string | null; timezone: string }>(
      `SELECT d.*, b.stripe_secret_enc AS secret, b.timezone FROM booking_deposits d JOIN businesses b ON b.id = d.business_id
        WHERE d.status = 'paying' AND d.created_at < now() - interval '30 minutes' ORDER BY d.created_at LIMIT 50`,
    )
  ).rows;
  let paid = 0;
  let released = 0;
  for (const d of rows) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: d.timezone }).format(new Date());
    try {
      if (d.payment_intent_id && d.secret) {
        const intent = await stripe.intent(crypto.decrypt(d.secret), d.payment_intent_id);
        if (intent.status === "succeeded") {
          const r = await recordDepositPaid(db, d.id, intent, today);
          if (r === "cancelled") await refundDeposit(db, crypto, stripe, { appointmentId: d.appointment_id, visitDate: d.visit_date, userId: null, today });
          paid++;
          continue;
        }
        // The card's payment is still going through: look again next time.
        if (intent.status === "processing") continue;
      }
      await db.query("UPDATE booking_deposits SET status = 'failed', settled_at = now() WHERE id = $1 AND status = 'paying'", [d.id]);
      await db.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL AND recurrence IS NULL", [d.appointment_id]);
      released++;
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  return { paid, released };
}
