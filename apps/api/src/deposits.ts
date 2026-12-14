import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { depositCents, formatCents, occurrenceDays, surchargeLabel, toDay, utcToZoned, type Recurrence } from "@sas/core";
import { recordAudit } from "./audit.js";
import { z } from "zod";
import { HttpError, requireMembership } from "./auth.js";
import { canSeeClient } from "./client-access.js";
import { bookedEmails } from "./booked-emails.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { depositRefundEmail, mailSettings, sendMail } from "./email.js";
import { recordAdBooking } from "./routes/ads.js";
import { StripeError, type StripeApi, type StripeIntent } from "./stripe.js";

/**
 * Deposits for online booking (owner, 2026-12-14, overnight batch c). The owner chose:
 *  - per service: a dollar amount or a percent of the price (blank = none);
 *  - paid by card when booking online (the business's own Stripe; the credit card surcharge applies as on
 *    every online card payment);
 *  - cancelled with more notice than the late-cancel window: refunded to the card in full; a late
 *    cancellation or a no-show: kept (and it counts toward that charge);
 *  - taken off the price at checkout.
 *
 * Books: the deposit is a sale of its own with a "deposit" line, owed to the client like a package until it
 * is used at checkout (a "deposit" payment) or kept (income on the day it is kept). Stripe gets amounts and
 * our ids only; the activity log gets ids and amounts only.
 */

export interface DepositCtx {
  db: Db;
  crypto: FieldCrypto;
  stripe: StripeApi;
  publicUrl?: string;
}

type Q = { query: Db["query"] };

export interface DepositRow {
  id: string;
  business_id: string;
  appointment_id: string;
  visit_date: string;
  client_id: string;
  amount_cents: number;
  fee_bps: number;
  fee_cents: number;
  status: "pending" | "held" | "used" | "kept" | "refunded" | "failed";
  payment_intent_id: string | null;
  sale_id: string | null;
  used_sale_id: string | null;
  kept_date: string | null;
  kept_kind: string | null;
  booking_enc: string | null;
}

/** What finishing an online booking needs once the card is through (kept encrypted on the deposit). */
export interface PendingBooking {
  name: string;
  email: string;
  staffName: string;
  formsOk: boolean;
  existing: boolean;
  ad?: string;
}

export type DepositResult =
  | { status: "held"; depositId: string; cents: number }
  | { status: "action"; depositId: string; clientSecret: string }
  | { status: "failed"; message: string };

async function inTx<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

/** The business takes card payments online (its own Stripe keys are connected). */
export const takesCards = (b: { stripe_secret_enc?: string | null; stripe_publishable_key?: string | null }) => !!(b.stripe_secret_enc && b.stripe_publishable_key);

/** A service's deposit in cents (0 = none). */
export async function serviceDeposit(q: Q, businessId: string, serviceId: string): Promise<number> {
  const s = (await q.query<{ price_cents: number; deposit_cents: number | null; deposit_pct: number | null }>("SELECT price_cents, deposit_cents, deposit_pct FROM services WHERE id = $1 AND business_id = $2", [serviceId, businessId])).rows[0];
  return s ? depositCents({ priceCents: s.price_cents, depositCents: s.deposit_cents, depositPct: s.deposit_pct }) : 0;
}

/** The deposit on a visit that is still live (being paid, or paid and waiting for the visit). */
export async function liveDeposit(q: Q, appointmentId: string, visitDate: string): Promise<DepositRow | null> {
  return (await q.query<DepositRow>("SELECT * FROM booking_deposits WHERE appointment_id = $1 AND visit_date = $2 AND status IN ('pending','held') LIMIT 1", [appointmentId, visitDate])).rows[0] ?? null;
}

/** A deposit follows its visit when the visit is moved (by staff, or by the client from the email link). */
export async function moveDeposit(c: Q, from: { appointmentId: string; date: string }, to: { appointmentId: string; date: string }): Promise<void> {
  await c.query("UPDATE booking_deposits SET appointment_id = $3, visit_date = $4 WHERE appointment_id = $1 AND visit_date = $2 AND status IN ('pending','held')", [from.appointmentId, from.date, to.appointmentId, to.date]);
}

/** A series changed from a date on: deposits on its later dates go with the new series (same dates). */
export async function moveSeriesDeposits(c: Q, fromAppointmentId: string, fromDate: string, toAppointmentId: string): Promise<void> {
  await c.query("UPDATE booking_deposits SET appointment_id = $3 WHERE appointment_id = $1 AND visit_date >= $2 AND status IN ('pending','held')", [fromAppointmentId, fromDate, toAppointmentId]);
}

/**
 * Keeps the deposit of a visit cancelled late or missed (inside the caller's transaction). Returns the amount
 * kept, which counts toward that visit's charge.
 */
export async function keepDeposit(c: Q, appointmentId: string, visitDate: string, kind: "no_show" | "late_cancel", today: string): Promise<number> {
  const r = await c.query<{ amount_cents: number }>(
    "UPDATE booking_deposits SET status = 'kept', kept_date = $3, kept_kind = $4, closed_at = now() WHERE appointment_id = $1 AND visit_date = $2 AND status = 'held' RETURNING amount_cents",
    [appointmentId, visitDate, today, kind],
  );
  return r.rows[0]?.amount_cents ?? 0;
}

/** A no-show mark taken off: the deposit kept for it is held again. Returns its amount (0 if none). */
export async function unkeepDeposit(c: Q, appointmentId: string, visitDate: string): Promise<number> {
  const r = await c.query<{ amount_cents: number }>(
    "UPDATE booking_deposits SET status = 'held', kept_date = NULL, kept_kind = NULL, closed_at = NULL WHERE appointment_id = $1 AND visit_date = $2 AND status = 'kept' AND kept_kind = 'no_show' RETURNING amount_cents",
    [appointmentId, visitDate],
  );
  return r.rows[0]?.amount_cents ?? 0;
}

const feeName = (bps: number) => (bps ? surchargeLabel(bps) : "Credit card surcharge");

/** Records the deposit's sale (once) after Stripe says the card went through. */
async function recordDepositSale(c: PoolClient, crypto: FieldCrypto, d: DepositRow, intent: StripeIntent): Promise<string> {
  const b = (await c.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [d.business_id])).rows[0]!;
  const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [d.business_id])).rows[0]!.user_id;
  const saleDate = utcToZoned(Date.now(), b.timezone).date;
  const total = d.amount_cents + d.fee_cents;
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${d.business_id}`]);
  const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [d.business_id])).rows[0]!.n;
  const saleId = (
    await c.query<{ id: string }>(
      `INSERT INTO sales (business_id, receipt_number, client_id, appointment_id, visit_date, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
       VALUES ($1,$2,$3,NULL,NULL,$4,$5,0,0,0,0,0,$6,0,$7) RETURNING id`,
      [d.business_id, receipt, d.client_id, saleDate, d.amount_cents, total, owner],
    )
  ).rows[0]!.id;
  await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,0,'deposit',$3,$2,1,false)", [saleId, d.amount_cents, crypto.encrypt("Deposit (online booking)")]);
  if (d.fee_cents) await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,1,'surcharge',$3,$2,1,false)", [saleId, d.fee_cents, crypto.encrypt(feeName(d.fee_bps))]);
  await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents, reference_enc) VALUES ($1,'card_online',$2,$3)", [saleId, total, crypto.encrypt(intent.id)]);
  return saleId;
}

/** Whether the visit is still on the schedule on that date. */
async function visitExists(q: Q, appointmentId: string, visitDate: string): Promise<boolean> {
  const a = (
    await q.query<{ start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[]; cancelled_at: Date | null }>(
      "SELECT start_date, start_minute, duration_minutes, recurrence, skip_dates, cancelled_at FROM appointments WHERE id = $1",
      [appointmentId],
    )
  ).rows[0];
  if (!a || a.cancelled_at) return false;
  const d = toDay(visitDate);
  return occurrenceDays({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, d, d + 1).length > 0;
}

/**
 * Charges the deposit's card (the deposit row and the visit are already made). The booking is finished
 * (confirmation sent) once it is through; a refused card cancels the visit.
 */
export async function chargeDeposit(ctx: DepositCtx, depositId: string, p: { secret: string; confirmationTokenId: string; returnUrl: string }): Promise<DepositResult> {
  const d = (await ctx.db.query<DepositRow>("SELECT * FROM booking_deposits WHERE id = $1", [depositId])).rows[0]!;
  let intent: StripeIntent;
  try {
    intent = await ctx.stripe.charge(p.secret, {
      amountCents: d.amount_cents + d.fee_cents, confirmationTokenId: p.confirmationTokenId, returnUrl: p.returnUrl, orderId: d.id, idempotencyKey: `deposit-${d.id}`, surchargeCents: d.fee_cents,
    });
  } catch (err) {
    await failDeposit(ctx.db, depositId);
    if (err instanceof StripeError && d.fee_cents > 0 && err.status === 400 && /surcharg/i.test(err.message)) {
      throw new HttpError(402, "surcharge_refused", "The credit card surcharge can't be added for this card, so it wasn't charged and nothing was booked. Please try a debit card.");
    }
    if (err instanceof StripeError && err.type === "card_error") return { status: "failed", message: `${err.message || "The card was declined."} Nothing was charged and nothing was booked.` };
    throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Nothing was charged and nothing was booked. Please try again.");
  }
  await ctx.db.query("UPDATE booking_deposits SET payment_intent_id = $2 WHERE id = $1", [depositId, intent.id]);
  return settleDeposit(ctx, depositId, intent);
}

/** The card didn't go through: the deposit fails and the visit booked for it is cancelled. */
async function failDeposit(db: Db, depositId: string): Promise<void> {
  await inTx(db, async (c) => {
    const d = (await c.query<DepositRow>("UPDATE booking_deposits SET status = 'failed', closed_at = now(), booking_enc = NULL WHERE id = $1 AND status = 'pending' RETURNING *", [depositId])).rows[0];
    if (d) await c.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1 AND recurrence IS NULL AND cancelled_at IS NULL", [d.appointment_id]);
  });
}

/** Finishes the deposit from Stripe's answer, exactly once. */
export async function settleDeposit(ctx: DepositCtx, depositId: string, intent: StripeIntent): Promise<DepositResult> {
  if (intent.status === "requires_action" || intent.status === "processing") return { status: "action", depositId, clientSecret: intent.client_secret ?? "" };
  if (intent.status !== "succeeded") {
    await failDeposit(ctx.db, depositId);
    return { status: "failed", message: `${intent.last_payment_error?.message ?? "The card didn't go through."} Nothing was charged and nothing was booked.` };
  }
  const out = await inTx(ctx.db, async (c) => {
    const d = (await c.query<DepositRow>("SELECT * FROM booking_deposits WHERE id = $1 FOR UPDATE", [depositId])).rows[0]!;
    if (d.sale_id) return { d, fresh: false, gone: false };
    if (intent.id !== d.payment_intent_id || intent.amount !== d.amount_cents + d.fee_cents) throw new Error("payment does not match the deposit");
    const saleId = await recordDepositSale(c, ctx.crypto, d, intent);
    // Paid after the time was let go (the bank's check took too long): it goes straight back.
    const gone = d.status === "failed" || !(await visitExists(c, d.appointment_id, d.visit_date));
    await c.query("UPDATE booking_deposits SET status = 'held', sale_id = $2, closed_at = NULL WHERE id = $1", [depositId, saleId]);
    return { d, fresh: true, gone };
  });
  if (out.fresh) {
    await recordAudit(ctx.db, { action: "deposit.paid", outcome: "success", actorUserId: null, businessId: out.d.business_id, resourceType: "appointment", resourceId: out.d.appointment_id, metadata: { depositId, cents: out.d.amount_cents } });
    if (out.gone) {
      await ctx.db.query("UPDATE booking_deposits SET booking_enc = NULL WHERE id = $1", [depositId]);
      await refundDeposit(ctx, depositId, { by: null, notify: false }).catch(() => undefined);
      return { status: "failed", message: "The time was no longer held, so your deposit was refunded to your card. Please book again." };
    }
    await finishBooking(ctx, depositId);
  }
  return { status: "held", depositId, cents: out.d.amount_cents };
}

/** "Your deposit of $20.00 was paid. It comes off the price at your visit." */
export const depositPaidLine = (cents: number) => `Your deposit of ${formatCents(cents)} was paid. It comes off the price at your visit.`;

/** After the deposit is through: the ad count, proof of the policy, and the emails (once). */
export async function finishBooking(ctx: DepositCtx, depositId: string): Promise<{ emailed: boolean; changeByLink: boolean } | null> {
  // Taken once: the old value comes back, and the row keeps no copy of the typed name and email.
  const d = (
    await ctx.db.query<DepositRow>(
      `UPDATE booking_deposits d SET booking_enc = NULL FROM (SELECT id, booking_enc FROM booking_deposits WHERE id = $1 FOR UPDATE) old
        WHERE d.id = old.id AND old.booking_enc IS NOT NULL RETURNING d.*, old.booking_enc`,
      [depositId],
    )
  ).rows[0];
  if (!d?.booking_enc) return null;
  const p = JSON.parse(ctx.crypto.decrypt(d.booking_enc)) as PendingBooking;
  await recordAdBooking(ctx.db, d.business_id, p.ad, d.appointment_id, !p.existing).catch(() => undefined);
  await recordAudit(ctx.db, { action: "booking.policy_agreed", outcome: "success", actorUserId: null, businessId: d.business_id, resourceType: "appointment", resourceId: d.appointment_id, metadata: { clientId: d.client_id } });
  const b = (await ctx.db.query("SELECT id, name, display_name, timezone, contact_phone, phone_contact FROM businesses WHERE id = $1", [d.business_id])).rows[0];
  const a = (await ctx.db.query<{ start_minute: number }>("SELECT start_minute FROM appointments WHERE id = $1", [d.appointment_id])).rows[0]!;
  return bookedEmails(ctx, b, {
    kind: "booked", clientId: d.client_id, appointmentId: d.appointment_id, date: d.visit_date, startMinute: a.start_minute, name: p.name, email: p.email, staffName: p.staffName, formsOk: p.formsOk,
    deposit: depositPaidLine(d.amount_cents),
  });
}

/**
 * Sends a deposit back to the card in full (surcharge included), recorded as a refund of its sale. For a
 * held deposit (cancelled in time, or by hand) or a kept one given back by hand (it is no longer income).
 */
export async function refundDeposit(ctx: DepositCtx, depositId: string, o: { by: string | null; notify: boolean; ip?: string }): Promise<number> {
  const secret = (await ctx.db.query<{ s: string | null }>("SELECT b.stripe_secret_enc AS s FROM booking_deposits d JOIN businesses b ON b.id = d.business_id WHERE d.id = $1", [depositId])).rows[0]?.s;
  if (!secret) throw new HttpError(400, "stripe_not_connected", "Stripe isn't connected, so the deposit can't go back to the card from here.");
  const done = await inTx(ctx.db, async (c) => {
    const d = (await c.query<DepositRow>("SELECT * FROM booking_deposits WHERE id = $1 FOR UPDATE", [depositId])).rows[0];
    if (!d) throw new HttpError(404, "not_found");
    if (d.status === "refunded") return null;
    if (!(d.status === "held" || d.status === "kept") || !d.sale_id || !d.payment_intent_id) throw new HttpError(409, "not_refundable", d.status === "used" ? "This deposit was already used at checkout." : "This deposit can't be refunded.");
    const back = Number((await c.query<{ t: string }>("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM sale_refunds WHERE sale_id = $1", [d.sale_id])).rows[0]!.t);
    const cents = d.amount_cents + d.fee_cents - back;
    const tz = (await c.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [d.business_id])).rows[0]!.timezone;
    let refund: { id: string; status: string } | null = null;
    if (cents > 0) {
      try {
        refund = await ctx.stripe.refund(ctx.crypto.decrypt(secret), { paymentIntentId: d.payment_intent_id, orderId: d.id, amountCents: cents, idempotencyKey: `deposit-refund-${d.id}` });
      } catch (err) {
        if (!(err instanceof StripeError && err.code === "charge_already_refunded")) {
          if (err instanceof StripeError) throw new HttpError(400, "stripe_refused", `Stripe didn't refund it: ${err.message}`);
          throw err;
        }
      }
      if (refund && (refund.status === "failed" || refund.status === "canceled")) throw new HttpError(400, "stripe_refused", "Stripe couldn't refund this card. Check the payment in your Stripe account.");
      const owner = o.by ?? (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [d.business_id])).rows[0]!.user_id;
      await c.query("INSERT INTO sale_refunds (sale_id, method, amount_cents, reason_enc, refund_date, created_by, stripe_refund_id) VALUES ($1,'card_online',$2,$3,$4,$5,$6)", [
        d.sale_id, cents, ctx.crypto.encrypt("Deposit refunded through Stripe"), utcToZoned(Date.now(), tz).date, owner, refund?.id ?? null,
      ]);
    }
    await c.query("UPDATE booking_deposits SET status = 'refunded', kept_date = NULL, kept_kind = NULL, stripe_refund_id = $2, closed_at = now() WHERE id = $1", [d.id, refund?.id ?? null]);
    return { d, cents };
  });
  if (!done) return 0;
  await recordAudit(ctx.db, { action: "deposit.refund", outcome: "success", actorUserId: o.by, businessId: done.d.business_id, resourceType: "appointment", resourceId: done.d.appointment_id, ip: o.ip, metadata: { depositId, cents: done.cents } });
  if (o.notify) await emailRefund(ctx, done.d, done.cents).catch(() => undefined);
  return done.cents;
}

async function emailRefund(ctx: DepositCtx, d: DepositRow, cents: number): Promise<void> {
  const mail = await mailSettings(ctx.db, ctx.crypto, d.business_id);
  const client = (await ctx.db.query<{ name_enc: string; email_enc: string | null }>("SELECT name_enc, email_enc FROM clients WHERE id = $1", [d.client_id])).rows[0];
  if (!mail || !client?.email_enc) return;
  const b = (await ctx.db.query("SELECT name, display_name FROM businesses WHERE id = $1", [d.business_id])).rows[0];
  const a = (await ctx.db.query<{ start_minute: number }>("SELECT start_minute FROM appointments WHERE id = $1", [d.appointment_id])).rows[0];
  const msg = depositRefundEmail({ clientName: ctx.crypto.decrypt(client.name_enc), business: b.display_name || b.name, date: d.visit_date, minute: a?.start_minute ?? 0, cents });
  const log = (
    await ctx.db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,'client_change',$2,$3,$4,'sending',1) RETURNING id", [
      d.business_id, d.client_id, d.appointment_id, d.visit_date,
    ])
  ).rows[0]!.id;
  try {
    await sendMail(mail, ctx.crypto.decrypt(client.email_enc), msg.subject, msg.text, msg.html);
    await ctx.db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
  } catch {
    await ctx.db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
  }
}

/**
 * Refunds every held deposit of a business whose visit is no longer on the schedule (cancelled in time,
 * a whole series cancelled or stopped). Late cancellations and no-shows were kept first, so they stay.
 */
export async function refundCancelledDeposits(ctx: DepositCtx, businessId: string | null, o: { by: string | null; notify: boolean; ip?: string }): Promise<number> {
  const rows = (
    await ctx.db.query<{ id: string; appointment_id: string; visit_date: string }>(
      `SELECT id, appointment_id, visit_date FROM booking_deposits WHERE status = 'held' ${businessId ? "AND business_id = $1" : ""} ORDER BY created_at LIMIT 200`,
      businessId ? [businessId] : [],
    )
  ).rows;
  let n = 0;
  for (const r of rows) {
    if (await visitExists(ctx.db, r.appointment_id, r.visit_date)) continue;
    try {
      if ((await refundDeposit(ctx, r.id, o)) > 0) n++;
    } catch {
      // Stripe refused or was unreachable: tried again by the background job.
    }
  }
  return n;
}

/** Background job: deposits whose buyer left during the bank's check, and deposits of visits cancelled meanwhile. */
export async function checkWaitingDeposits(ctx: DepositCtx): Promise<{ held: number; failed: number; refunded: number }> {
  const waiting = (
    await ctx.db.query(
      `SELECT d.id, d.payment_intent_id, d.created_at < now() - interval '30 minutes' AS old, b.stripe_secret_enc
         FROM booking_deposits d JOIN businesses b ON b.id = d.business_id
        WHERE d.status = 'pending' AND d.created_at < now() - interval '2 minutes' ORDER BY d.created_at LIMIT 50`,
    )
  ).rows;
  let held = 0;
  let failed = 0;
  for (const w of waiting) {
    try {
      if (!w.payment_intent_id || !w.stripe_secret_enc) {
        if (w.old) {
          await failDeposit(ctx.db, w.id);
          failed++;
        }
        continue;
      }
      const intent = await ctx.stripe.intent(ctx.crypto.decrypt(w.stripe_secret_enc), w.payment_intent_id);
      if (intent.status === "succeeded") {
        if ((await settleDeposit(ctx, w.id, intent)).status === "held") held++;
      } else if (["canceled", "requires_payment_method"].includes(intent.status) || w.old) {
        // Left unpaid for 30 minutes: the time is let go (a later payment is refunded when it lands).
        await failDeposit(ctx.db, w.id);
        failed++;
      }
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  const refunded = await refundCancelledDeposits(ctx, null, { by: null, notify: true });
  return { held, failed, refunded };
}

/** For staff screens: the deposit on a visit (any status but failed), newest first. */
export async function visitDeposit(q: Q, appointmentId: string, visitDate: string) {
  const d = (
    await q.query<DepositRow>("SELECT * FROM booking_deposits WHERE appointment_id = $1 AND visit_date = $2 AND status <> 'failed' ORDER BY created_at DESC LIMIT 1", [appointmentId, visitDate])
  ).rows[0];
  return d ? { id: d.id, cents: d.amount_cents, feeCents: d.fee_cents, status: d.status, saleId: d.sale_id, usedSaleId: d.used_sale_id, keptDate: d.kept_date, keptKind: d.kept_kind } : null;
}

/** Staff screens: a visit's deposit (checkout takes it off the price); owners and admins send one back to the card. */
export function registerDeposits(app: FastifyInstance, ctx: DepositCtx): void {
  const { db } = ctx;
  app.get<{ Params: { id: string; appointmentId: string }; Querystring: { date?: string } }>("/api/businesses/:id/appointments/:appointmentId/deposit", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const appointmentId = z.uuid().parse(req.params.appointmentId);
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date);
    const a = (await db.query<{ client_id: string }>("SELECT client_id FROM appointments WHERE id = $1 AND business_id = $2", [appointmentId, m.businessId])).rows[0];
    if (!a) throw new HttpError(404, "not_found");
    if (!(await canSeeClient(db, m.businessId, m.userId, a.client_id))) throw new HttpError(404, "not_found");
    return { deposit: await visitDeposit(db, appointmentId, date), canRefund: m.role === "owner" || m.role === "admin" };
  });

  app.post<{ Params: { id: string; depositId: string } }>("/api/businesses/:id/deposits/:depositId/refund", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (m.role !== "owner" && m.role !== "admin") throw new HttpError(403, "forbidden", "Only owners and admins can send money back to a card.");
    const depositId = z.uuid().parse(req.params.depositId);
    if (!(await db.query("SELECT 1 FROM booking_deposits WHERE id = $1 AND business_id = $2", [depositId, m.businessId])).rowCount) throw new HttpError(404, "not_found");
    const cents = await refundDeposit(ctx, depositId, { by: m.userId, notify: true, ip: req.ip });
    return { refundedCents: cents };
  });
}
