import { assertCounted } from "./left-out-sales.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { formatCents, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import { syncSale } from "../ledger.js";
import type { Db } from "../db.js";
import { StripeError, type StripeApi } from "../stripe.js";
import { emailReceipt } from "./portal-pay.js";

/**
 * Refunding a no-show or late-cancel fee a client paid in the client portal (owner, 2026-12-14).
 * The owner chose: full or part; the credit card surcharge goes back in proportion; owners and admins
 * only; once the whole payment is back, the fee is marked waived (not owed again); a refund receipt
 * is emailed to the client.
 *
 * HIPAA: Stripe gets an amount and our ids only; audited with ids and amounts.
 */

type Q = { query: Db["query"] };

/** What can still be refunded on the portal payment behind a sale, in fees (before the surcharge). */
export async function portalRefundable(q: Q, businessId: string, saleId: string) {
  const p = (
    await q.query<{ id: string; client_id: string; amount_cents: number; fee_cents: number; payment_intent_id: string; outcome_ids: string[] }>(
      "SELECT id, client_id, amount_cents, fee_cents, payment_intent_id, outcome_ids FROM portal_fee_payments WHERE sale_id = $1 AND business_id = $2 AND status = 'paid'",
      [saleId, businessId],
    )
  ).rows[0];
  if (!p) return null;
  const back = Number((await q.query<{ t: string }>("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM sale_refunds WHERE portal_fee_payment_id = $1", [p.id])).rows[0]!.t);
  const total = p.amount_cents + p.fee_cents;
  const leftTotal = total - back;
  // Fees left = the share of what's left that isn't surcharge.
  const leftFees = leftTotal >= total ? p.amount_cents : Math.round((leftTotal * p.amount_cents) / total);
  return { payment: p, total, leftTotal, leftFees };
}

/** The money back to the card for refunding `fees` of the fees: the fees plus their share of the surcharge. */
export function cardAmountFor(fees: number, p: { amount_cents: number; fee_cents: number }, left: { leftFees: number; leftTotal: number }): number {
  if (fees >= left.leftFees) return left.leftTotal; // the rest, so rounding never leaves a cent behind
  return fees + Math.round((fees * p.fee_cents) / p.amount_cents);
}

export function registerPortalRefunds(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; stripe: StripeApi; publicUrl?: string }): void {
  const { db, crypto, stripe, publicUrl } = deps;

  app.post<{ Params: { id: string; saleId: string } }>("/api/businesses/:id/sales/:saleId/refund-portal-payment", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (m.role !== "owner" && m.role !== "admin") throw new HttpError(403, "forbidden", "Only owners and admins can send money back to a card.");
    const saleId = z.uuid().parse(req.params.saleId);
    await assertCounted(db, saleId);
    const body = z
      .object({ feeCents: z.number().int().positive("Enter the amount to refund."), reason: z.string().trim().max(200).optional() })
      .parse(req.body);
    const b = (await db.query("SELECT stripe_secret_enc, timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    if (!b.stripe_secret_enc) throw new HttpError(400, "stripe_not_connected", "Connect Stripe first (More, then Sell gift certificates online).");
    const today = utcToZoned(Date.now(), b.timezone).date;
    const c = await db.connect();
    let refunded = 0;
    let clientId = "";
    let whole = false;
    try {
      await c.query("BEGIN");
      // One refund at a time per sale.
      if (!(await c.query("SELECT 1 FROM sales WHERE id = $1 AND business_id = $2 FOR UPDATE", [saleId, m.businessId])).rowCount) throw new HttpError(404, "not_found");
      const r = await portalRefundable(c, m.businessId, saleId);
      if (!r) throw new HttpError(404, "not_found", "This sale wasn't paid in the client portal.");
      if (r.leftTotal <= 0) throw new HttpError(409, "already_refunded", "This payment was already refunded in full.");
      if (body.feeCents > r.leftFees) throw new HttpError(400, "invalid_input", `At most ${formatCents(r.leftFees)} of the fee can still be refunded.`);
      refunded = cardAmountFor(body.feeCents, r.payment, r);
      clientId = r.payment.client_id;
      const rowId = randomUUID();
      let refund: { id: string; status: string };
      try {
        refund = await stripe.refund(crypto.decrypt(b.stripe_secret_enc), { paymentIntentId: r.payment.payment_intent_id, orderId: saleId, amountCents: refunded, idempotencyKey: `portal-refund-${rowId}` });
      } catch (err) {
        if (err instanceof StripeError) throw new HttpError(400, "stripe_refused", `Stripe didn't refund it: ${err.message}`);
        throw err;
      }
      if (refund.status === "failed" || refund.status === "canceled") throw new HttpError(400, "stripe_refused", "Stripe couldn't refund this card. Check the payment in your Stripe account.");
      await c.query(
        "INSERT INTO sale_refunds (id, sale_id, method, amount_cents, reason_enc, refund_date, created_by, stripe_refund_id, portal_fee_payment_id) VALUES ($1,$2,'card_online',$3,$4,$5,$6,$7,$8)",
        [rowId, saleId, refunded, crypto.encrypt(body.reason || "Client portal payment refunded through Stripe"), today, m.userId, refund.id, r.payment.id],
      );
      await syncSale(c, crypto, m.businessId, saleId, m.userId);
      // All of it back: the fees are waived, so they aren't owed again.
      whole = refunded === r.leftTotal;
      if (whole) {
        await c.query(
          "UPDATE visit_outcomes SET fee_status = 'waived', fee_sale_id = NULL, fee_closed_by = $3, fee_closed_at = now() WHERE id = ANY($1) AND business_id = $2 AND fee_status = 'paid' AND fee_sale_id = $4",
          [r.payment.outcome_ids, m.businessId, m.userId, saleId],
        );
      }
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      if (err instanceof HttpError && err.status !== 404 && err.status !== 403) {
        await recordAudit(db, { action: "portal.fee_refund", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip });
      }
      throw err;
    } finally {
      c.release();
    }
    await recordAudit(db, {
      action: "portal.fee_refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip,
      metadata: { amountCents: refunded, feeCents: body.feeCents, waived: whole },
    });
    // The client gets the updated receipt; the refund stands even if the email can't go.
    let emailed = true;
    await emailReceipt(db, crypto, m.businessId, saleId, clientId, publicUrl, refunded).catch(() => {
      emailed = false;
    });
    return { refundedCents: refunded, waived: whole, emailed };
  });
}
