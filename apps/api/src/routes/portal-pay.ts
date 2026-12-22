import { createHash, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { formatCents, formatInvoiceNumber, ReachBy, surchargeLabel, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, maskEmail } from "../auth.js";
import { systemMailSettings } from "../code-mail.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendClientMail } from "../email.js";
import { storedName } from "../encrypt-names.js";
import { publicBase } from "../intake-links.js";
import { portalHtml, portalText, portalUrl } from "../portal-link.js";
import { receiptDate, receiptFileName, receiptPdf, type ClientReceipt } from "../receipt-pdf.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { loadSurcharge, quoteView, surchargeRefused } from "../surcharge.js";
import { BANK_CHECK_DAYS, BANK_PENDING_MESSAGE, businessOnlineTypes, emailBankFailed, paymentChoice, paymentWord } from "../online-pay.js";
import { invoicePayable, invoicePayToken } from "./invoice-pay.js";
import type { PortalBusiness, PortalClient, PortalMailer } from "./portal.js";
import { syncSale } from "../ledger.js";

/**
 * Client portal, part 2 (owner, 2026-12-13: "Start 1"). Signed-in clients:
 *  - pay what they owe by card: unpaid invoices (including balances carried over from QuickBooks) through
 *    the invoice's own pay page, and unpaid no-show and late-cancel charges here, recorded as a sale once
 *    Stripe says it succeeded, exactly once. The credit card surcharge applies as on invoice pay links;
 *  - see, download (PDF), print and email themselves their receipts;
 *  - change their email address: a code goes to the new address, and the old one is told it changed.
 *
 * HIPAA: only the session's own clients' records; Stripe gets amounts and our ids only; every view, payment
 * and change is in the activity log with ids and amounts only; emails carry no service or health details
 * beyond the receipt the client asked for, sent to their own address on file.
 */

export interface PortalCtx {
  db: Db;
  crypto: FieldCrypto;
  config: Config;
  stripe: StripeApi;
  mailer: PortalMailer;
  business(slug: string): Promise<PortalBusiness>;
  session(req: FastifyRequest, b: PortalBusiness): Promise<{ id: string; clients: PortalClient[] }>;
  clientsFor(businessId: string, hash: string): Promise<PortalClient[]>;
  emailHash(businessId: string, email: string): string;
}

const CODE_MINUTES = 10;
const CODE_MAX_TRIES = 5;
const slugParam = z.object({ slug: z.string().min(1).max(60) });
const tokenId = z.string().regex(/^ctoken_[A-Za-z0-9_]+$/, "Enter your card details again.");
const feeLineName = (kind: string, date: string) =>
  `${kind === "no_show" ? "No-show fee" : "Late-cancel fee"} (${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${date}T00:00:00Z`))})`;
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

type Q = { query: Db["query"] };

/** What the session's clients owe, and whether each can be paid by card here. */
export async function portalOwed(db: Db, businessId: string, clients: PortalClient[]) {
  const ids = clients.map((c) => c.id);
  const names = new Map(clients.map((c) => [c.id, c.name]));
  const b = (await db.query("SELECT invoice_card_payments, stripe_secret_enc, stripe_publishable_key FROM businesses WHERE id = $1", [businessId])).rows[0];
  const stripeOn = !!(b?.stripe_secret_enc && b.stripe_publishable_key);
  const invoices = (
    await db.query(
      `SELECT i.id, i.client_id, i.number, i.invoice_date, i.due_date, i.opening, i.total_cents - COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)::int AS balance
         FROM invoices i WHERE i.business_id = $1 AND i.client_id = ANY($2) AND i.state = 'sent'
        ORDER BY i.due_date, i.number`,
      [businessId, ids],
    )
  ).rows.filter((r) => r.balance > 0);
  const fees = (
    await db.query("SELECT id, client_id, kind, visit_date, fee_cents FROM visit_outcomes WHERE business_id = $1 AND client_id = ANY($2) AND fee_status = 'owed' ORDER BY visit_date", [businessId, ids])
  ).rows;
  const surcharge = await loadSurcharge(db, businessId);
  const pending = (
    await db.query<{ cents: number }>("SELECT COALESCE(SUM(amount_cents), 0)::int AS cents FROM portal_fee_payments WHERE business_id = $1 AND client_id = ANY($2) AND status = 'pending' AND processing_at IS NOT NULL", [businessId, ids])
  ).rows[0]!.cents;
  return {
    invoices: invoices.map((r) => ({
      id: r.id as string, clientId: r.client_id as string, clientName: names.get(r.client_id) ?? "", number: formatInvoiceNumber(r.number), date: r.invoice_date as string,
      dueDate: r.due_date as string, balanceCents: r.balance as number, carriedOver: r.opening as boolean,
    })),
    fees: fees.map((r) => ({ id: r.id as string, clientId: r.client_id as string, clientName: names.get(r.client_id) ?? "", kind: r.kind as "no_show" | "late_cancel", date: r.visit_date as string, cents: r.fee_cents as number })),
    /** Invoices are paid on their own pay page; it needs the invoice card setting and Stripe. */
    invoicesByCard: stripeOn && !!b.invoice_card_payments,
    feesByCard: stripeOn,
    publishableKey: stripeOn ? (b.stripe_publishable_key as string) : null,
    surchargeNotice: surcharge.notice,
    /** The ways to pay here: card, plus a bank account and Cash App Pay where the business turned them on. */
    methodTypes: stripeOn ? await businessOnlineTypes(db, businessId) : [],
    /** Charges paid from a bank account and still clearing (3-5 business days). */
    feesPendingCents: pending,
  };
}

type Settled =
  | { status: "paid"; receiptId: string }
  | { status: "action"; attemptId: string; clientSecret: string }
  | { status: "failed"; message: string }
  | { status: "pending"; message: string };

/** Records a succeeded portal fee payment as a sale, exactly once; refunds it if the charges changed meanwhile. */
export function portalFeeBook(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string) {
  async function settle(attemptId: string, intent: StripeIntent): Promise<Settled> {
    if (intent.status === "requires_action" && intent.client_secret) return { status: "action", attemptId, clientSecret: intent.client_secret };
    if (intent.status === "processing") {
      await db.query("UPDATE portal_fee_payments SET processing_at = COALESCE(processing_at, now()) WHERE id = $1 AND status = 'pending'", [attemptId]);
      return { status: "pending", message: BANK_PENDING_MESSAGE };
    }
    if (intent.status !== "succeeded") {
      if (["canceled", "requires_payment_method"].includes(intent.status)) {
        const gone = (
          await db.query("UPDATE portal_fee_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending' RETURNING business_id, client_id, amount_cents, processing_at", [attemptId])
        ).rows[0];
        // A bank payment that was clearing and came back: the client and the business are told.
        if (gone?.processing_at) {
          const c = (await db.query("SELECT email_enc FROM clients WHERE id = $1", [gone.client_id])).rows[0];
          const link = await portalUrl(db, gone.business_id, publicUrl).catch(() => null);
          await emailBankFailed(db, crypto, { businessId: gone.business_id, clientEmail: c?.email_enc ? crypto.decrypt(c.email_enc) : null, amountCents: gone.amount_cents, what: "a missed or late-cancelled visit charge", payLink: link });
          await recordAudit(db, { action: "portal.fee_payment", outcome: "failure", businessId: gone.business_id, resourceType: "client", resourceId: gone.client_id, metadata: { attemptId, reason: "bank_returned" } });
        }
      }
      return { status: "failed", message: intent.last_payment_error?.message ?? "The payment didn't go through, so nothing was charged. Please try again or use another way to pay." };
    }
    const c = await db.connect();
    let outcome: { kind: "new"; saleId: string } | { kind: "done"; saleId: string } | { kind: "refund" } = { kind: "refund" };
    let a!: { business_id: string; client_id: string; amount_cents: number; fee_cents: number; fee_bps: number; sale_id: string | null; status: string; outcome_ids: string[]; payment_intent_id: string; method_type: string };
    try {
      await c.query("BEGIN");
      a = (await c.query("SELECT * FROM portal_fee_payments WHERE id = $1 FOR UPDATE", [attemptId])).rows[0];
      if (a.status === "paid" && a.sale_id) {
        outcome = { kind: "done", saleId: a.sale_id };
      } else {
        const fees = (
          await c.query<{ id: string; kind: string; visit_date: string; fee_cents: number; fee_status: string; client_id: string }>(
            "SELECT id, kind, visit_date, fee_cents, fee_status, client_id FROM visit_outcomes WHERE id = ANY($1) AND business_id = $2 ORDER BY visit_date FOR UPDATE",
            [a.outcome_ids, a.business_id],
          )
        ).rows;
        const unchanged =
          fees.length === a.outcome_ids.length &&
          fees.every((f) => f.fee_status === "owed" && f.client_id === a.client_id) &&
          fees.reduce((t, f) => t + f.fee_cents, 0) === a.amount_cents &&
          intent.amount === a.amount_cents + a.fee_cents &&
          intent.id === a.payment_intent_id;
        if (!unchanged) {
          await c.query("UPDATE portal_fee_payments SET status = 'failed', finished_at = now() WHERE id = $1", [attemptId]);
        } else {
          const tz = (await c.query("SELECT timezone FROM businesses WHERE id = $1", [a.business_id])).rows[0].timezone;
          const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [a.business_id])).rows[0]!.user_id;
          const total = a.amount_cents + a.fee_cents;
          await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${a.business_id}`]);
          const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [a.business_id])).rows[0]!.n;
          const saleId = (
            await c.query<{ id: string }>(
              `INSERT INTO sales (business_id, receipt_number, client_id, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
               VALUES ($1,$2,$3,$4,$5,0,0,0,0,0,$6,0,$7) RETURNING id`,
              [a.business_id, receipt, a.client_id, utcToZoned(Date.now(), tz).date, a.amount_cents, total, owner],
            )
          ).rows[0]!.id;
          for (const [i, f] of fees.entries()) {
            await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable, visit_outcome_id) VALUES ($1,$2,'fee',$3,$4,1,false,$5)", [
              saleId, i, crypto.encrypt(feeLineName(f.kind, f.visit_date)), f.fee_cents, f.id,
            ]);
            await c.query("UPDATE visit_outcomes SET fee_status = 'paid', fee_sale_id = $2, fee_closed_at = now() WHERE id = $1", [f.id, saleId]);
          }
          if (a.fee_cents) {
            await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,$2,'surcharge',$3,$4,1,false)", [
              saleId, fees.length, crypto.encrypt(surchargeLabel(a.fee_bps)), a.fee_cents,
            ]);
          }
          await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents, reference_enc, online_type) VALUES ($1,'card_online',$2,$3,$4)", [saleId, total, crypto.encrypt(intent.id), a.method_type]);
          await c.query("UPDATE portal_fee_payments SET status = 'paid', sale_id = $2, finished_at = now() WHERE id = $1", [attemptId, saleId]);
          await syncSale(c, crypto, a.business_id, saleId, null);
          outcome = { kind: "new", saleId };
        }
      }
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    if (outcome.kind === "done") return { status: "paid", receiptId: outcome.saleId };
    if (outcome.kind === "refund") {
      // Staff recorded or waived a charge while the client was paying: the whole payment goes back.
      const secret = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [a.business_id])).rows[0]?.stripe_secret_enc;
      if (secret) await stripe.refund(crypto.decrypt(secret), { paymentIntentId: intent.id, orderId: attemptId, idempotencyKey: `portal-fees-refund-${attemptId}` }).catch(() => null);
      await recordAudit(db, { action: "portal.fee_payment", outcome: "failure", businessId: a.business_id, resourceType: "client", resourceId: a.client_id, metadata: { attemptId, reason: "changed_refunded" } });
      return { status: "failed", message: `What you owe changed while you were paying, so your ${paymentWord(a.method_type)} was refunded in full. Please reload this page.` };
    }
    await recordAudit(db, {
      action: "portal.fee_payment", outcome: "success", businessId: a.business_id, resourceType: "sale", resourceId: outcome.saleId,
      metadata: { clientId: a.client_id, amountCents: a.amount_cents, feeCents: a.fee_cents, charges: a.outcome_ids.length },
    });
    await emailReceipt(db, crypto, a.business_id, outcome.saleId, a.client_id, publicUrl).catch(() => {});
    return { status: "paid", receiptId: outcome.saleId };
  }
  return { settle };
}

/** A receipt from the session's own clients, or not found. */
async function loadReceipt(db: Q, crypto: FieldCrypto, businessId: string, clientIds: string[], saleId: string, names: Map<string, string>): Promise<ClientReceipt> {
  const s = (
    await db.query(
      `SELECT s.*, COALESCE(b.display_name, b.name) AS business FROM sales s JOIN businesses b ON b.id = s.business_id WHERE s.id = $1 AND s.business_id = $2 AND s.client_id = ANY($3)`,
      [saleId, businessId, clientIds],
    )
  ).rows[0];
  if (!s) throw new HttpError(404, "not_found", "That receipt wasn't found.");
  const lines = (await db.query("SELECT kind, name_enc, unit_cents, quantity, discount_cents FROM sale_lines WHERE sale_id = $1 ORDER BY position", [saleId])).rows;
  const payments = (await db.query("SELECT method, amount_cents, online_type FROM sale_payments WHERE sale_id = $1 ORDER BY seq", [saleId])).rows;
  const refunds = (await db.query("SELECT refund_date, amount_cents FROM sale_refunds WHERE sale_id = $1 ORDER BY created_at", [saleId])).rows;
  return {
    id: s.id, number: s.receipt_number, date: s.sale_date, business: s.business, clientName: names.get(s.client_id) ?? "",
    lines: lines.map((l) => ({ name: storedName(crypto, l), quantity: l.quantity, amountCents: l.unit_cents * l.quantity - (l.discount_cents ?? 0), surcharge: l.kind === "surcharge" })),
    subtotalCents: s.subtotal_cents, discountCents: s.discount_cents, taxCents: s.tax_cents, taxRateBps: s.tax_rate_bps, tipCents: s.tip_cents, totalCents: s.total_cents,
    payments: payments.map((p) => ({ method: p.method, amountCents: p.amount_cents, onlineType: p.online_type as string | null })),
    refunds: refunds.map((r) => ({ date: r.refund_date, amountCents: r.amount_cents })),
  };
}

async function logoOf(db: Q, businessId: string) {
  const l = (await db.query<{ logo: Buffer | null; logo_mime: string | null }>("SELECT logo, logo_mime FROM businesses WHERE id = $1", [businessId])).rows[0];
  return l?.logo && l.logo_mime ? { bytes: l.logo, mime: l.logo_mime } : null;
}

/** Emails a receipt (PDF attached) to the client's own address on file. */
export async function emailReceipt(db: Db, crypto: FieldCrypto, businessId: string, saleId: string, clientId: string, publicUrl?: string, refundCents?: number): Promise<void> {
  const settings = await mailSettings(db, crypto, businessId);
  if (!settings) throw new HttpError(503, "email_not_set_up", "This business can't send email yet. Download the receipt instead.");
  const c = (await db.query("SELECT name_enc, email_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId, businessId])).rows[0];
  if (!c?.email_enc) throw new HttpError(400, "no_email", "There's no email address on file.");
  const name = crypto.decrypt(c.name_enc);
  const r = await loadReceipt(db, crypto, businessId, [clientId], saleId, new Map([[clientId, name]]));
  const first = name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const portal = await portalUrl(db, businessId, publicUrl).catch(() => null);
  const lines = refundCents
    ? [`Hi ${first},`, `${formatCents(refundCents)} from receipt #${r.number} was refunded to the card you paid with. Refunds can take 5 to 10 business days to show on your statement.`, "The updated receipt is attached as a PDF."]
    : [`Hi ${first},`, `Your receipt #${r.number} from ${r.business} (${receiptDate(r.date)}, ${formatCents(r.totalCents)}) is attached as a PDF.`, "Thank you."];
  await sendClientMail(
    settings, crypto.decrypt(c.email_enc), refundCents ? `Your refund from ${r.business}` : `Your receipt from ${r.business}`, [...lines, ...(portal ? [portalText(portal)] : []), r.business].join("\n\n"),
    `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:560px">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}${portal ? portalHtml(portal, esc) : ""}<p>${esc(r.business)}</p></div>`,
    [{ filename: receiptFileName(r), content: await receiptPdf(r, await logoOf(db, businessId)), contentType: "application/pdf" }],
  );
}

export function registerPortalExtras(app: FastifyInstance, ctx: PortalCtx): void {
  const { db, crypto, config, stripe } = ctx;
  const book = portalFeeBook(db, crypto, stripe, config.PUBLIC_URL);
  const signedIn = async (req: FastifyRequest) => {
    const b = await ctx.business(slugParam.parse(req.params).slug);
    return { b, s: await ctx.session(req, b) };
  };
  const stripeOf = async (businessId: string) => {
    const r = (await db.query("SELECT stripe_secret_enc, stripe_publishable_key FROM businesses WHERE id = $1", [businessId])).rows[0];
    if (!r?.stripe_secret_enc || !r.stripe_publishable_key) throw new HttpError(400, "cards_off", "This business isn't taking card payments online right now. Please contact them to pay.");
    return crypto.decrypt(r.stripe_secret_enc) as string;
  };
  const owedFees = async (q: Q, businessId: string, clientId: string, lock = false) =>
    (
      await q.query<{ id: string; fee_cents: number }>(
        `SELECT id, fee_cents FROM visit_outcomes WHERE business_id = $1 AND client_id = $2 AND fee_status = 'owed' ORDER BY visit_date${lock ? " FOR UPDATE" : ""}`,
        [businessId, clientId],
      )
    ).rows;
  const mine = (s: { clients: PortalClient[] }, clientId: string) => {
    if (!s.clients.some((c) => c.id === clientId)) throw new HttpError(404, "not_found");
  };

  // ---- Invoices: the invoice's own pay page ------------------------------------------------
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/invoice-pay", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { b, s } = await signedIn(req);
    const { invoiceId } = z.object({ invoiceId: z.uuid() }).parse(req.body);
    const ok = (await db.query("SELECT 1 FROM invoices WHERE id = $1 AND business_id = $2 AND client_id = ANY($3)", [invoiceId, b.id, s.clients.map((c) => c.id)])).rowCount;
    if (!ok) throw new HttpError(404, "not_found", "That invoice wasn't found.");
    if (!(await invoicePayable(db, b.id, invoiceId))) throw new HttpError(409, "not_payable", "This invoice can't be paid by card online. It may already be paid; please reload the page.");
    await recordAudit(db, { action: "portal.invoice_pay_link", outcome: "success", businessId: b.id, resourceType: "invoice", resourceId: invoiceId, ip: req.ip });
    return { path: `/pay/${await invoicePayToken(db, crypto, invoiceId)}` };
  });

  // ---- No-show and late-cancel charges, paid here ------------------------------------------
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/fees/quote", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { b, s } = await signedIn(req);
    const body = z.object({ clientId: z.uuid(), confirmationTokenId: tokenId }).parse(req.body);
    mine(s, body.clientId);
    const secret = await stripeOf(b.id);
    const owed = (await owedFees(db, b.id, body.clientId)).reduce((t, f) => t + f.fee_cents, 0);
    if (owed <= 0) throw new HttpError(409, "paid", "Nothing is owed. Thank you!");
    const bps = (await loadSurcharge(db, b.id)).bpsToday;
    const choice = await paymentChoice(stripe, secret, body.confirmationTokenId, owed, bps, await businessOnlineTypes(db, b.id));
    return quoteView(owed, choice.feeCents, bps);
  });

  app.post<{ Params: { slug: string } }>("/api/portal/:slug/fees/pay", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { b, s } = await signedIn(req);
    const body = z
      .object({ clientId: z.uuid(), confirmationTokenId: tokenId, expectedCents: z.number().int().min(1), expectedTotalCents: z.number().int().min(1).optional() })
      .parse(req.body);
    mine(s, body.clientId);
    const secret = await stripeOf(b.id);
    const feeBps = (await loadSurcharge(db, b.id)).bpsToday;
    const { type, feeCents } = await paymentChoice(stripe, secret, body.confirmationTokenId, body.expectedCents, feeBps, await businessOnlineTypes(db, b.id));
    if (feeCents > 0 && body.expectedTotalCents !== body.expectedCents + feeCents) {
      throw new HttpError(409, "total_changed", `The total with this card is ${formatCents(body.expectedCents + feeCents)}. Check it and pay again.`);
    }
    // A payment left waiting for the bank's check for over 15 minutes: finish it if it went through, otherwise let it go.
    for (const old of (await db.query("SELECT id, payment_intent_id FROM portal_fee_payments WHERE client_id = $1 AND status = 'pending' AND processing_at IS NULL AND created_at < now() - interval '15 minutes'", [body.clientId])).rows) {
      const intent = old.payment_intent_id ? await stripe.intent(secret, old.payment_intent_id).catch(() => null) : null;
      if (intent?.status === "succeeded" || intent?.status === "processing") await book.settle(old.id, intent);
      else await db.query("UPDATE portal_fee_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending'", [old.id]);
    }
    const c = await db.connect();
    let attemptId: string;
    let owed: number;
    try {
      await c.query("BEGIN");
      await c.query("SELECT 1 FROM clients WHERE id = $1 FOR UPDATE", [body.clientId]);
      const fees = await owedFees(c, b.id, body.clientId, true);
      owed = fees.reduce((t, f) => t + f.fee_cents, 0);
      if (owed <= 0) throw new HttpError(409, "paid", "Nothing is owed. Thank you!");
      if (owed !== body.expectedCents) throw new HttpError(409, "amount_changed", `The amount owed is now ${formatCents(owed)}. Check it and pay again.`);
      const busy = (await c.query<{ processing_at: Date | null }>("SELECT processing_at FROM portal_fee_payments WHERE client_id = $1 AND status = 'pending'", [body.clientId])).rows[0];
      if (busy?.processing_at) throw new HttpError(409, "bank_pending", "A bank payment for these charges is clearing (3 to 5 business days). It counts as paid once it clears.");
      if (busy) throw new HttpError(409, "in_progress", "A payment is being finished. Wait a few minutes and reload this page.");
      attemptId = (
        await c.query<{ id: string }>("INSERT INTO portal_fee_payments (business_id, client_id, outcome_ids, amount_cents, fee_cents, fee_bps, method_type) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [
          b.id, body.clientId, fees.map((f) => f.id), owed, feeCents, feeCents ? feeBps : 0, type,
        ])
      ).rows[0]!.id;
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    const base = (await publicBase(db, b.id, config.PUBLIC_URL)) ?? `${req.protocol}://${req.host}`;
    let intent: StripeIntent;
    try {
      intent = await stripe.charge(secret, {
        amountCents: owed + feeCents,
        surchargeCents: feeCents,
        confirmationTokenId: body.confirmationTokenId,
        returnUrl: `${base}/portal/${encodeURIComponent(b.booking_slug)}?feePayment=${attemptId}`,
        orderId: attemptId,
        methodTypes: [type],
        // A card token pays once: a double click never charges twice.
        idempotencyKey: `portal-fees-${createHash("sha256").update(body.confirmationTokenId).digest("hex").slice(0, 40)}`,
      });
    } catch (err) {
      await db.query("UPDATE portal_fee_payments SET status = 'failed', finished_at = now() WHERE id = $1", [attemptId]);
      await recordAudit(db, { action: "portal.fee_payment", outcome: "failure", businessId: b.id, resourceType: "client", resourceId: body.clientId, ip: req.ip });
      if (err instanceof StripeError && err.type === "card_error") throw new HttpError(402, "card_declined", err.message);
      const refused = surchargeRefused(err, feeCents);
      if (refused) throw refused;
      throw new HttpError(502, "stripe_unavailable", "The payment didn't go through. Your card wasn't charged. Please try again.");
    }
    const claimed = await db
      .query("UPDATE portal_fee_payments SET payment_intent_id = $2 WHERE id = $1", [attemptId, intent.id])
      .then(() => true)
      .catch((err: { code?: string }) => {
        if (err.code !== "23505") throw err;
        return false;
      });
    if (!claimed) {
      await db.query("UPDATE portal_fee_payments SET status = 'failed', finished_at = now() WHERE id = $1", [attemptId]);
      const first = (await db.query<{ id: string }>("SELECT id FROM portal_fee_payments WHERE payment_intent_id = $1", [intent.id])).rows[0];
      if (!first) throw new HttpError(409, "conflict", "Please reload the page.");
      attemptId = first.id;
    }
    const result = await book.settle(attemptId, intent);
    reply.code(result.status === "paid" || result.status === "pending" ? 201 : 200);
    return result;
  });

  /** After the bank's check (3-D Secure), the page asks again: recorded once Stripe says it's paid. */
  app.post<{ Params: { slug: string; attemptId: string } }>("/api/portal/:slug/fees/:attemptId/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const { b, s } = await signedIn(req);
    const id = z.uuid().safeParse(req.params.attemptId);
    if (!id.success) throw new HttpError(404, "not_found");
    const a = (await db.query("SELECT payment_intent_id FROM portal_fee_payments WHERE id = $1 AND business_id = $2 AND client_id = ANY($3)", [id.data, b.id, s.clients.map((c) => c.id)])).rows[0];
    if (!a?.payment_intent_id) throw new HttpError(404, "not_found");
    return book.settle(id.data, await stripe.intent(await stripeOf(b.id), a.payment_intent_id));
  });

  // ---- Receipts -----------------------------------------------------------------------------
  const receiptParams = (req: FastifyRequest) => {
    const id = z.uuid().safeParse((req.params as { saleId: string }).saleId);
    if (!id.success) throw new HttpError(404, "not_found", "That receipt wasn't found.");
    return id.data;
  };
  const namesOf = (s: { clients: PortalClient[] }) => new Map(s.clients.map((c) => [c.id, c.name]));

  app.get<{ Params: { slug: string; saleId: string } }>("/api/portal/:slug/receipts/:saleId", async (req) => {
    const { b, s } = await signedIn(req);
    const r = await loadReceipt(db, crypto, b.id, s.clients.map((c) => c.id), receiptParams(req), namesOf(s));
    await recordAudit(db, { action: "portal.receipt_view", outcome: "success", businessId: b.id, resourceType: "sale", resourceId: r.id, ip: req.ip });
    return { ...r, logoUrl: b.logo_mime && b.booking_enabled ? `/api/book/${b.booking_slug}/logo?v=${b.logo_version}` : null };
  });

  app.get<{ Params: { slug: string; saleId: string } }>("/api/portal/:slug/receipts/:saleId/pdf", async (req, reply) => {
    const { b, s } = await signedIn(req);
    const r = await loadReceipt(db, crypto, b.id, s.clients.map((c) => c.id), receiptParams(req), namesOf(s));
    const pdf = await receiptPdf(r, await logoOf(db, b.id));
    await recordAudit(db, { action: "portal.receipt_download", outcome: "success", businessId: b.id, resourceType: "sale", resourceId: r.id, ip: req.ip });
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${receiptFileName(r)}"`)
      .header("Cache-Control", "no-store")
      .send(pdf);
  });

  app.post<{ Params: { slug: string; saleId: string } }>("/api/portal/:slug/receipts/:saleId/email", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const { b, s } = await signedIn(req);
    const saleId = receiptParams(req);
    const sale = (await db.query<{ client_id: string }>("SELECT client_id FROM sales WHERE id = $1 AND business_id = $2 AND client_id = ANY($3)", [saleId, b.id, s.clients.map((c) => c.id)])).rows[0];
    if (!sale) throw new HttpError(404, "not_found", "That receipt wasn't found.");
    try {
      await emailReceipt(db, crypto, b.id, saleId, sale.client_id, config.PUBLIC_URL);
    } catch (err) {
      await recordAudit(db, { action: "portal.receipt_email", outcome: "failure", businessId: b.id, resourceType: "sale", resourceId: saleId, ip: req.ip });
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, "email_failed", "The receipt couldn't be emailed just now. Please try again, or download it.");
    }
    await recordAudit(db, { action: "portal.receipt_email", outcome: "success", businessId: b.id, resourceType: "sale", resourceId: saleId, ip: req.ip });
    return { sentTo: maskEmail(s.clients.find((c) => c.id === sale.client_id)!.email) };
  });

  // ---- Changing the email address -------------------------------------------------------------
  const changeCodeHash = (businessId: string, sessionId: string, code: string) => crypto.lookup(`portal-email-change:${businessId}:${sessionId}:${code}`);

  app.post<{ Params: { slug: string } }>("/api/portal/:slug/email/code", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const { b, s } = await signedIn(req);
    const { email } = z.object({ email: z.email("Enter the new email address, like name@example.com.").max(254) }).parse(req.body);
    const next = email.trim();
    const hash = ctx.emailHash(b.id, next);
    if (hash === ctx.emailHash(b.id, s.clients[0]!.email)) throw new HttpError(400, "same_email", "That's already your email address.");
    const ids = new Set(s.clients.map((c) => c.id));
    if ((await ctx.clientsFor(b.id, hash)).some((c) => !ids.has(c.id))) {
      throw new HttpError(409, "email_taken", "That email address is already on file here for someone else. Please contact the business to change it.");
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    try {
      await ctx.mailer(next, { id: b.id, name: b.name }, code, "email_change");
    } catch (err) {
      await recordAudit(db, { action: "portal.email_code", outcome: "failure", businessId: b.id, resourceType: "client", resourceId: s.clients[0]!.id, ip: req.ip });
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, "code_email_failed", "The code couldn't be emailed just now. Please try again in a minute.");
    }
    await db.query("UPDATE portal_email_changes SET expires_at = now() WHERE session_id = $1 AND used_at IS NULL AND expires_at > now()", [s.id]);
    await db.query("INSERT INTO portal_email_changes (business_id, session_id, new_email_enc, new_hash, code_hash, expires_at) VALUES ($1,$2,$3,$4,$5, now() + $6 * interval '1 minute')", [
      b.id, s.id, crypto.encrypt(next), hash, changeCodeHash(b.id, s.id, code), CODE_MINUTES,
    ]);
    await recordAudit(db, { action: "portal.email_code", outcome: "success", businessId: b.id, resourceType: "client", resourceId: s.clients[0]!.id, ip: req.ip });
    return { sentTo: maskEmail(next) };
  });

  app.post<{ Params: { slug: string } }>("/api/portal/:slug/email/confirm", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const { b, s } = await signedIn(req);
    const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from the email.") }).parse(req.body);
    const row = (
      await db.query<{ id: string; code_hash: string; new_email_enc: string; new_hash: string }>(
        `UPDATE portal_email_changes SET attempts = attempts + 1
          WHERE id = (SELECT id FROM portal_email_changes WHERE session_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1) AND attempts < $2
          RETURNING id, code_hash, new_email_enc, new_hash`,
        [s.id, CODE_MAX_TRIES],
      )
    ).rows[0];
    if (!row || row.code_hash !== changeCodeHash(b.id, s.id, code)) {
      await recordAudit(db, { action: "portal.email_change", outcome: "failure", businessId: b.id, resourceType: "client", resourceId: s.clients[0]!.id, ip: req.ip });
      throw new HttpError(400, "code_wrong", "That code didn't work. Check the newest email, or send a new code.");
    }
    const ids = s.clients.map((c) => c.id);
    if ((await ctx.clientsFor(b.id, row.new_hash)).some((c) => !ids.includes(c.id))) {
      throw new HttpError(409, "email_taken", "That email address is already on file here for someone else. Please contact the business to change it.");
    }
    const next = crypto.decrypt(row.new_email_enc);
    const old = s.clients[0]!.email;
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("UPDATE portal_email_changes SET used_at = now() WHERE id = $1", [row.id]);
      // Everyone shown in this portal shares the address (a family): all of them move to the new one.
      await c.query("UPDATE clients SET email_enc = $3 WHERE business_id = $1 AND id = ANY($2)", [b.id, ids, crypto.encrypt(next)]);
      await c.query("UPDATE portal_sessions SET email_hash = $2 WHERE id = $1", [s.id, row.new_hash]);
      // Other sign-ins with the old address end, and unused codes for it stop working.
      await c.query("DELETE FROM portal_sessions WHERE business_id = $1 AND email_hash = $2 AND id <> $3", [b.id, ctx.emailHash(b.id, old), s.id]);
      await c.query("UPDATE portal_codes SET expires_at = now() WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL", [b.id, ctx.emailHash(b.id, old)]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    await recordAudit(db, { action: "portal.email_change", outcome: "success", businessId: b.id, resourceType: "client", resourceId: ids[0]!, ip: req.ip, metadata: { clients: ids.length } });
    // The old address is told, in case someone else made the change.
    try {
      const settings = (await mailSettings(db, crypto, b.id)) ?? systemMailSettings(config);
      if (settings) {
        const lines = [
          `The email address for your client portal at ${b.name} was changed to ${maskEmail(next)}. Emails from ${b.name} will go to the new address from now on.`,
          `If you didn't make this change, please contact ${b.name} right away${b.contact_phone ? ` (${ReachBy(b.phone_contact, b.contact_phone)})` : ""}.`,
        ];
        await sendClientMail(settings, old, `Your email address at ${b.name} was changed`, lines.join("\n\n"), lines.map((l) => `<p>${esc(l)}</p>`).join(""));
      }
    } catch {
      await recordAudit(db, { action: "portal.email_change_notice", outcome: "failure", businessId: b.id, resourceType: "client", resourceId: ids[0]!, ip: req.ip });
    }
    return { email: next };
  });
}

/** The background check: finishes portal fee payments whose client left during the bank's check. */
export async function checkWaitingPortalFeePayments(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string): Promise<{ paid: number; failed: number }> {
  const book = portalFeeBook(db, crypto, stripe, publicUrl);
  const waiting = (
    await db.query(
      `SELECT a.id, a.payment_intent_id, a.created_at < now() - interval '1 day' AS old, b.stripe_secret_enc
         FROM portal_fee_payments a JOIN businesses b ON b.id = a.business_id
        WHERE a.status = 'pending' AND a.payment_intent_id IS NOT NULL AND a.created_at > now() - make_interval(days => $1) AND a.created_at < now() - interval '2 minutes'
          AND b.stripe_secret_enc IS NOT NULL ORDER BY a.processing_at NULLS FIRST, a.created_at LIMIT 50`,
      [BANK_CHECK_DAYS],
    )
  ).rows;
  let paid = 0;
  let failed = 0;
  for (const a of waiting) {
    try {
      const intent = await stripe.intent(crypto.decrypt(a.stripe_secret_enc), a.payment_intent_id);
      if (intent.status === "succeeded") {
        if ((await book.settle(a.id, intent)).status === "paid") paid++;
      } else if (intent.status === "processing") {
        await book.settle(a.id, intent);
      } else if (["canceled", "requires_payment_method"].includes(intent.status)) {
        await book.settle(a.id, intent);
        failed++;
      } else if (a.old) {
        await db.query("UPDATE portal_fee_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending'", [a.id]);
        failed++;
      }
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  return { paid, failed };
}
