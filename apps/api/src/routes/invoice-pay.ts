import type { FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { brandPalette, can, formatCents, formatInvoiceNumber, utcToZoned, ReachBy } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import { syncInvoice } from "../ledger.js";
import type { Db } from "../db.js";
import { mailSettings, sendClientMail } from "../email.js";
import { publicBase } from "../intake-links.js";
import { portalHtml, portalText, portalUrl } from "../portal-link.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { loadSurcharge, quoteView, surchargeRefused } from "../surcharge.js";
import { BANK_CHECK_DAYS, BANK_PENDING_MESSAGE, businessOnlineTypes, emailBankFailed, paymentChoice, paymentWord } from "../online-pay.js";
import { invoiceCore } from "./invoices.js";

/**
 * Clients pay an invoice by card through the business's own Stripe account (owner, 2026-12-08).
 * Each sent invoice gets a private link; the page shows only the business, the invoice number,
 * the due date and the amount owed (no client name or services). Stripe gets amounts and our
 * ids only. A payment is recorded on the invoice once Stripe says it succeeded, exactly once.
 */

type Q = { query: Db["query"] };

/** The pay link for an invoice, or null when card payments are off or nothing is owed. Makes the link on first use. */
export async function invoicePayLink(db: Db, crypto: FieldCrypto, businessId: string, invoiceId: string, publicUrl?: string): Promise<string | null> {
  if (!(await invoicePayable(db, businessId, invoiceId))) return null;
  const base = await publicBase(db, businessId, publicUrl);
  if (!base) return null;
  return `${base}/pay/${await invoicePayToken(db, crypto, invoiceId)}`;
}

/** Whether a client can pay this invoice by card now: card payments on, Stripe connected, sent and something owed. */
export async function invoicePayable(db: Pick<Db, "query">, businessId: string, invoiceId: string): Promise<boolean> {
  const b = (await db.query("SELECT invoice_card_payments, stripe_secret_enc, stripe_publishable_key FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b?.invoice_card_payments || !b.stripe_secret_enc || !b.stripe_publishable_key) return false;
  const i = (
    await db.query(
      `SELECT state, total_cents,
              COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = invoices.id AND p.removed_at IS NULL), 0)::int AS paid
         FROM invoices WHERE id = $1 AND business_id = $2`,
      [invoiceId, businessId],
    )
  ).rows[0];
  return !!i && i.state === "sent" && i.total_cents - i.paid > 0;
}

/** The invoice's private pay-link token, made on first use. */
export async function invoicePayToken(db: Pick<Db, "query">, crypto: FieldCrypto, invoiceId: string): Promise<string> {
  const i = (await db.query("SELECT pay_token_enc FROM invoices WHERE id = $1", [invoiceId])).rows[0];
  if (i?.pay_token_enc) return crypto.decrypt(i.pay_token_enc);
  const fresh = randomBytes(24).toString("base64url");
  const set = await db.query("UPDATE invoices SET pay_token_enc = $2, pay_token_lookup = $3 WHERE id = $1 AND pay_token_lookup IS NULL RETURNING id", [
    invoiceId, crypto.encrypt(fresh), crypto.lookup(fresh),
  ]);
  return set.rowCount ? fresh : crypto.decrypt((await db.query("SELECT pay_token_enc FROM invoices WHERE id = $1", [invoiceId])).rows[0].pay_token_enc);
}

type Settled =
  | { status: "paid"; balanceCents: number }
  | { status: "action"; attemptId: string; clientSecret: string }
  | { status: "failed"; message: string }
  /** A bank payment sent and clearing (3-5 business days): recorded once Stripe says it cleared. */
  | { status: "pending"; message: string };

/** Records a succeeded card payment on its invoice, exactly once (by Stripe's payment id). */
export function invoiceCardBook(db: Db, crypto: FieldCrypto, publicUrl?: string) {
  async function settle(attemptId: string, intent: StripeIntent): Promise<Settled> {
    if (intent.status === "requires_action" && intent.client_secret) return { status: "action", attemptId, clientSecret: intent.client_secret };
    if (intent.status === "processing") {
      await db.query("UPDATE invoice_card_attempts SET processing_at = COALESCE(processing_at, now()) WHERE id = $1 AND status = 'pending'", [attemptId]);
      return { status: "pending", message: BANK_PENDING_MESSAGE };
    }
    if (intent.status !== "succeeded") {
      if (["canceled", "requires_payment_method"].includes(intent.status)) {
        const gone = (
          await db.query("UPDATE invoice_card_attempts SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending' RETURNING business_id, invoice_id, amount_cents, processing_at", [attemptId])
        ).rows[0];
        // A bank payment that was clearing and came back: the client and the business are told.
        if (gone?.processing_at) await bankFailed(gone.business_id, gone.invoice_id, gone.amount_cents);
      }
      return { status: "failed", message: intent.last_payment_error?.message ?? "The payment didn't go through, so nothing was charged. Please try again or use another way to pay." };
    }
    const c = await db.connect();
    let newPayment: { id: string; businessId: string; invoiceId: string; amount: number; fee: number; type: string } | null = null;
    try {
      await c.query("BEGIN");
      const a = (await c.query("SELECT * FROM invoice_card_attempts WHERE id = $1 FOR UPDATE", [attemptId])).rows[0];
      if (a.status !== "paid") {
        const tz = (await c.query("SELECT timezone FROM businesses WHERE id = $1", [a.business_id])).rows[0].timezone;
        const paidDate = utcToZoned(Date.now(), tz).date;
        const pid = (
          await c.query<{ id: string }>(
            "INSERT INTO invoice_payments (invoice_id, business_id, paid_date, method, amount_cents, payment_intent_id, fee_cents, fee_bps, online_type) VALUES ($1,$2,$3,'card_online',$4,$5,$6,$7,$8) RETURNING id",
            [a.invoice_id, a.business_id, paidDate, a.amount_cents, intent.id, a.fee_cents, a.fee_bps, a.method_type],
          )
        ).rows[0]!.id;
        await c.query("UPDATE invoice_card_attempts SET status = 'paid', payment_id = $2, finished_at = now() WHERE id = $1", [attemptId, pid]);
        await syncInvoice(c, crypto, a.business_id, a.invoice_id);
        newPayment = { id: pid, businessId: a.business_id, invoiceId: a.invoice_id, amount: a.amount_cents, fee: a.fee_cents, type: a.method_type };
      }
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    const a = (await db.query("SELECT invoice_id, business_id FROM invoice_card_attempts WHERE id = $1", [attemptId])).rows[0];
    if (newPayment) {
      await recordAudit(db, {
        action: "invoice.card_payment", outcome: "success", actorUserId: null, businessId: newPayment.businessId, resourceType: "invoice", resourceId: newPayment.invoiceId,
        metadata: { paymentId: newPayment.id, amountCents: newPayment.amount, feeCents: newPayment.fee, type: newPayment.type },
      });
      await sendPaidEmail(db, crypto, newPayment.businessId, newPayment.invoiceId, newPayment.amount, newPayment.fee, publicUrl, newPayment.type).catch(() => {});
    }
    const v = await invoiceCore(db, crypto).view({ businessId: a.business_id, userId: null }, a.invoice_id);
    return { status: "paid", balanceCents: v.balanceCents };
  }

  async function bankFailed(businessId: string, invoiceId: string, amountCents: number) {
    const r = (await db.query("SELECT i.number, i.email_to_enc, c.email_enc FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1", [invoiceId])).rows[0];
    const to = r?.email_to_enc ? crypto.decrypt(r.email_to_enc) : r?.email_enc ? crypto.decrypt(r.email_enc) : null;
    const payLink = await invoicePayLink(db, crypto, businessId, invoiceId, publicUrl).catch(() => null);
    await emailBankFailed(db, crypto, { businessId, clientEmail: to, amountCents, what: `invoice ${formatInvoiceNumber(r.number)}`, payLink });
    await recordAudit(db, { action: "invoice.card_payment", outcome: "failure", actorUserId: null, businessId, resourceType: "invoice", resourceId: invoiceId, metadata: { reason: "bank_returned", amountCents } });
  }
  return { settle };
}

/** A short thank-you to the address the invoice was emailed to: the amount and the invoice number only. */
async function sendPaidEmail(db: Db, crypto: FieldCrypto, businessId: string, invoiceId: string, amountCents: number, feeCents = 0, publicUrl?: string, type = "card") {
  const settings = await mailSettings(db, crypto, businessId);
  if (!settings) return;
  const r = (await db.query("SELECT i.number, i.email_to_enc, c.email_enc FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1", [invoiceId])).rows[0];
  const to = r?.email_to_enc ? crypto.decrypt(r.email_to_enc) : r?.email_enc ? crypto.decrypt(r.email_enc) : null;
  if (!to) return;
  const b = (await db.query("SELECT name, display_name, contact_phone, phone_contact FROM businesses WHERE id = $1", [businessId])).rows[0];
  const business = b.display_name || b.name;
  const no = formatInvoiceNumber(r.number);
  const v = await invoiceCore(db, crypto).view({ businessId, userId: null }, invoiceId);
  const lines = [
    feeCents
      ? `Thank you. ${business} received your card payment of ${formatCents(amountCents + feeCents)} for invoice ${no}: ${formatCents(amountCents)} toward the invoice and a credit card surcharge of ${formatCents(feeCents)}.`
      : `Thank you. ${business} received your ${paymentWord(type)} of ${formatCents(amountCents)} for invoice ${no}.`,
    v.balanceCents > 0 ? `Still owed on this invoice: ${formatCents(v.balanceCents)}.` : "This invoice is paid in full.",
    ...(b.contact_phone ? [`Questions? ${ReachBy(b.phone_contact, b.contact_phone)}.`] : []),
  ];
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const portal = await portalUrl(db, businessId, publicUrl).catch(() => null);
  await sendClientMail(
    settings, to, `Payment received: invoice ${no} from ${business}`, [...lines, ...(portal ? [portalText(portal)] : [])].join("\n\n"),
    `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:560px">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}${portal ? portalHtml(portal, esc) : ""}</div>`,
  );
}

export async function registerInvoicePay(app: FastifyInstance, { db, crypto, config, stripe }: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi }): Promise<void> {
  const book = invoiceCardBook(db, crypto, config.PUBLIC_URL);
  const core = invoiceCore(db, crypto);

  /** The invoice behind a pay link, with its business. Not found for a wrong link or when card payments are off. */
  async function byToken(q: Q, token: string, lock = false) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, "not_found", "This payment link isn't valid. Ask the business for a new one.");
    const row = (
      await q.query(
        `SELECT i.id, i.business_id, i.state, i.number, i.due_date, i.total_cents,
                COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)::int AS paid,
                b.name, b.display_name, b.brand_color, b.logo_mime, b.logo_version, b.booking_slug, b.contact_phone, b.phone_contact, b.timezone, b.closed_at,
                b.invoice_card_payments, b.stripe_secret_enc, b.stripe_publishable_key,
                (SELECT COALESCE(SUM(a.amount_cents), 0)::int FROM invoice_card_attempts a WHERE a.invoice_id = i.id AND a.status = 'pending' AND a.processing_at IS NOT NULL) AS bank_pending
           FROM invoices i JOIN businesses b ON b.id = i.business_id
          WHERE i.pay_token_lookup = $1 ${lock ? "FOR UPDATE OF i" : ""}`,
        [crypto.lookup(token)],
      )
    ).rows[0];
    if (!row || row.closed_at || row.state === "draft") throw new HttpError(404, "not_found", "This payment link isn't valid. Ask the business for a new one.");
    return row;
  }
  const cardsOn = (r: { invoice_card_payments: boolean; stripe_secret_enc: string | null; stripe_publishable_key: string | null }) =>
    r.invoice_card_payments && !!r.stripe_secret_enc && !!r.stripe_publishable_key;

  app.get<{ Params: { token: string } }>("/api/pay/:token", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const r = await byToken(db, req.params.token);
    const balance = r.state === "sent" ? Math.max(0, r.total_cents - r.paid) : 0;
    const surcharge = await loadSurcharge(db, r.business_id);
    return {
      business: r.display_name || r.name,
      palette: r.brand_color ? brandPalette(r.brand_color) : null,
      logoUrl: r.logo_mime && r.booking_slug ? `/api/book/${r.booking_slug}/logo?v=${r.logo_version}` : null,
      phone: r.contact_phone ?? "",
      phoneVia: r.phone_contact,
      invoiceNumber: formatInvoiceNumber(r.number),
      dueDate: r.due_date,
      totalCents: r.total_cents,
      balanceCents: balance,
      void: r.state === "void",
      cardsOn: cardsOn(r),
      publishableKey: cardsOn(r) ? r.stripe_publishable_key : null,
      /** The ways to pay here: card, plus a bank account and Cash App Pay where the business turned them on. */
      methodTypes: cardsOn(r) ? await businessOnlineTypes(db, r.business_id) : [],
      /** A bank payment sent and still clearing: the invoice stays open until it clears. */
      bankPendingCents: r.bank_pending as number,
      /** The credit card surcharge charged today (0 before its start date), and the notice to show. */
      feeBps: surcharge.bpsToday,
      surchargeNotice: surcharge.notice,
    };
  });

  const tokenId = z.string().regex(/^ctoken_[A-Za-z0-9_]+$/, "Enter your card details again.");

  /** Once the card is entered: what it costs with this card (credit card surcharge), shown before Pay. */
  app.post<{ Params: { token: string } }>("/api/pay/:token/quote", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const body = z.object({ confirmationTokenId: tokenId }).parse(req.body);
    const r = await byToken(db, req.params.token);
    if (!cardsOn(r)) throw new HttpError(400, "cards_off", "This business isn't taking card payments online right now. Please contact them to pay.");
    const balance = r.state === "sent" ? r.total_cents - r.paid : 0;
    if (balance <= 0) throw new HttpError(409, "paid", r.state === "void" ? "This invoice was canceled, so nothing is owed." : "This invoice is already paid. Thank you!");
    const bps = (await loadSurcharge(db, r.business_id)).bpsToday;
    const choice = await paymentChoice(stripe, crypto.decrypt(r.stripe_secret_enc), body.confirmationTokenId, balance, bps, await businessOnlineTypes(db, r.business_id));
    return quoteView(balance, choice.feeCents, bps);
  });

  app.post<{ Params: { token: string } }>("/api/pay/:token", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ confirmationTokenId: tokenId, expectedCents: z.number().int().min(1), expectedTotalCents: z.number().int().min(1).optional() }).parse(req.body);
    const r = await byToken(db, req.params.token);
    if (!cardsOn(r)) throw new HttpError(400, "cards_off", "This business isn't taking card payments online right now. Please contact them to pay.");
    if (r.state === "void") throw new HttpError(409, "invoice_void", "This invoice was canceled, so nothing is owed.");
    const secret = crypto.decrypt(r.stripe_secret_enc);
    // The credit card surcharge for this card, on what the client said they're paying (checked again below).
    const feeBps = (await loadSurcharge(db, r.business_id)).bpsToday;
    const { type, feeCents } = await paymentChoice(stripe, secret, body.confirmationTokenId, body.expectedCents, feeBps, await businessOnlineTypes(db, r.business_id));
    if (feeCents > 0 && body.expectedTotalCents !== body.expectedCents + feeCents) {
      throw new HttpError(409, "total_changed", `The total with this card is ${formatCents(body.expectedCents + feeCents)}. Check it and pay again.`);
    }

    // A payment left waiting for the bank's check for over 15 minutes: finish it if it went through, otherwise let it go.
    // A bank payment that is clearing stays: it's finished by the background check.
    for (const old of (await db.query("SELECT id, payment_intent_id FROM invoice_card_attempts WHERE invoice_id = $1 AND status = 'pending' AND processing_at IS NULL AND created_at < now() - interval '15 minutes'", [r.id])).rows) {
      const intent = old.payment_intent_id ? await stripe.intent(secret, old.payment_intent_id).catch(() => null) : null;
      if (intent?.status === "succeeded" || intent?.status === "processing") await book.settle(old.id, intent);
      else await db.query("UPDATE invoice_card_attempts SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending'", [old.id]);
    }

    // One card payment per invoice at a time, for exactly what is owed right now.
    const c = await db.connect();
    let attemptId: string;
    let balance: number;
    try {
      await c.query("BEGIN");
      const i = await byToken(c, req.params.token, true);
      balance = i.total_cents - i.paid;
      if (balance <= 0) throw new HttpError(409, "paid", "This invoice is already paid. Thank you!");
      if (balance !== body.expectedCents) throw new HttpError(409, "amount_changed", `The amount owed is now ${formatCents(balance)}. Check it and pay again.`);
      const busy = (await c.query<{ processing_at: Date | null }>("SELECT processing_at FROM invoice_card_attempts WHERE invoice_id = $1 AND status = 'pending'", [i.id])).rows[0];
      if (busy?.processing_at) throw new HttpError(409, "bank_pending", "A bank payment for this invoice is clearing (3 to 5 business days). It counts as paid once it clears.");
      if (busy) throw new HttpError(409, "in_progress", "A payment for this invoice is being finished. Wait a few minutes and reload this page.");
      attemptId = (
        await c.query<{ id: string }>("INSERT INTO invoice_card_attempts (business_id, invoice_id, amount_cents, fee_cents, fee_bps, method_type) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [
          i.business_id, i.id, balance, feeCents, feeCents ? feeBps : 0, type,
        ])
      ).rows[0]!.id;
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }

    const base = config.PUBLIC_URL ?? `${req.protocol}://${req.host}`;
    let intent: StripeIntent;
    try {
      intent = await stripe.charge(secret, {
        amountCents: balance + feeCents,
        surchargeCents: feeCents,
        confirmationTokenId: body.confirmationTokenId,
        returnUrl: `${base}/pay/${encodeURIComponent(req.params.token)}?attempt=${attemptId}`,
        orderId: attemptId,
        methodTypes: [type],
        // A card token pays once: a double click never charges twice.
        idempotencyKey: `invoice-${createHash("sha256").update(body.confirmationTokenId).digest("hex").slice(0, 40)}`,
      });
    } catch (err) {
      await db.query("UPDATE invoice_card_attempts SET status = 'failed', finished_at = now() WHERE id = $1", [attemptId]);
      await recordAudit(db, { action: "invoice.card_payment", outcome: "failure", actorUserId: null, businessId: r.business_id, resourceType: "invoice", resourceId: r.id, ip: req.ip });
      if (err instanceof StripeError && err.type === "card_error") throw new HttpError(402, "card_declined", err.message);
      const refused = surchargeRefused(err, feeCents);
      if (refused) throw refused;
      throw new HttpError(502, "stripe_unavailable", "The payment didn't go through. Your card wasn't charged. Please try again.");
    }
    // A double click with the same card token: Stripe answers with the first payment, which another attempt already holds.
    const claimed = await db
      .query("UPDATE invoice_card_attempts SET payment_intent_id = $2 WHERE id = $1", [attemptId, intent.id])
      .then(() => true)
      .catch((err: { code?: string }) => {
        if (err.code !== "23505") throw err;
        return false;
      });
    if (!claimed) {
      await db.query("UPDATE invoice_card_attempts SET status = 'failed', finished_at = now() WHERE id = $1", [attemptId]);
      const first = (await db.query<{ id: string }>("SELECT id FROM invoice_card_attempts WHERE payment_intent_id = $1", [intent.id])).rows[0];
      if (!first) throw new HttpError(409, "conflict", "Please reload the page.");
      attemptId = first.id;
    }
    const result = await book.settle(attemptId, intent);
    if (result.status === "failed") await recordAudit(db, { action: "invoice.card_payment", outcome: "failure", actorUserId: null, businessId: r.business_id, resourceType: "invoice", resourceId: r.id, ip: req.ip });
    reply.code(result.status === "paid" || result.status === "pending" ? 201 : 200);
    return result;
  });

  /** After the bank's check (3-D Secure), the page asks again: recorded once Stripe says it's paid. */
  app.post<{ Params: { token: string; attemptId: string } }>("/api/pay/:token/attempts/:attemptId/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const r = await byToken(db, req.params.token);
    const id = z.uuid().safeParse(req.params.attemptId);
    if (!id.success) throw new HttpError(404, "not_found");
    const a = (await db.query("SELECT payment_intent_id FROM invoice_card_attempts WHERE id = $1 AND invoice_id = $2", [id.data, r.id])).rows[0];
    if (!a?.payment_intent_id || !r.stripe_secret_enc) throw new HttpError(404, "not_found");
    return book.settle(id.data, await stripe.intent(crypto.decrypt(r.stripe_secret_enc), a.payment_intent_id));
  });

  // ---- Staff: the link, refunds, the setting ---------------------------------------------------

  /** The invoice's pay link, to copy and send another way (text message). */
  app.get<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/pay-link", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!can(m.role, "phi:read") || !can(m.role, "finance:write")) throw new HttpError(403, "forbidden", "Your role can't use invoices.");
    const id = z.uuid().safeParse(req.params.invoiceId);
    if (!id.success) throw new HttpError(404, "not_found");
    await core.load(db, m, id.data);
    const url = await invoicePayLink(db, crypto, m.businessId, id.data, config.PUBLIC_URL);
    await recordAudit(db, { action: "invoice.pay_link", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id.data, ip: req.ip });
    return { url };
  });

  /** Gives a card payment back through Stripe (owners and admins): the whole payment, then it leaves the invoice's totals. */
  app.post<{ Params: { id: string; invoiceId: string; paymentId: string } }>("/api/businesses/:id/invoices/:invoiceId/payments/:paymentId/refund", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    if (!can(m.role, "phi:read") || !can(m.role, "finance:write")) throw new HttpError(403, "forbidden", "Your role can't use invoices.");
    const invoiceId = z.uuid().safeParse(req.params.invoiceId);
    const paymentId = z.uuid().safeParse(req.params.paymentId);
    if (!invoiceId.success || !paymentId.success) throw new HttpError(404, "not_found");
    const b = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await core.load(c, m, invoiceId.data, true);
      const p = (await c.query("SELECT * FROM invoice_payments WHERE id = $1 AND invoice_id = $2 FOR UPDATE", [paymentId.data, invoiceId.data])).rows[0];
      if (!p) throw new HttpError(404, "not_found");
      if (p.method !== "card_online" || !p.payment_intent_id) throw new HttpError(400, "invalid_input", "Only a card payment made online can be refunded through Stripe.");
      if (p.removed_at) throw new HttpError(409, "already_refunded", "This payment was already refunded or removed.");
      if (!b.stripe_secret_enc) throw new HttpError(400, "invalid_input", "Connect your Stripe account first (More, Sell gift certificates online).");
      let refund: { id: string; status: string };
      try {
        refund = await stripe.refund(crypto.decrypt(b.stripe_secret_enc), { paymentIntentId: p.payment_intent_id, orderId: p.id, idempotencyKey: `invoice-refund-${p.id}` });
      } catch (err) {
        if (err instanceof StripeError) {
          const other = err.status === 404 ? " It may have been paid with your other Stripe keys (test or live): connect those keys, refund, then switch back." : "";
          throw new HttpError(400, "stripe_refused", `Stripe didn't refund it: ${err.message}${other}`);
        }
        throw err;
      }
      if (refund.status === "failed" || refund.status === "canceled") throw new HttpError(400, "stripe_refused", "Stripe couldn't refund this card. Check the payment in your Stripe account.");
      await c.query("UPDATE invoice_payments SET removed_at = now(), stripe_refund_id = $2 WHERE id = $1", [p.id, refund.id]);
      await syncInvoice(c, crypto, m.businessId, invoiceId.data, m.userId);
      await c.query("COMMIT");
      await recordAudit(db, { action: "invoice.card_refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: invoiceId.data, ip: req.ip, metadata: { paymentId: p.id, amountCents: p.amount_cents, feeCents: p.fee_cents } });
      // Stripe gives back the whole card payment, surcharge included.
      return { ok: true, refundedCents: (p.amount_cents + p.fee_cents) as number };
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      if (err instanceof HttpError && err.status !== 404) {
        await recordAudit(db, { action: "invoice.card_refund", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: invoiceId.data, ip: req.ip });
      }
      throw err;
    } finally {
      c.release();
    }
  });
}

/** The background check: finishes card payments whose client left during the bank's check, and bank payments once they clear (or fail). */
export async function checkWaitingInvoicePayments(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string): Promise<{ paid: number; failed: number }> {
  const book = invoiceCardBook(db, crypto, publicUrl);
  const waiting = (
    await db.query(
      `SELECT a.id, a.payment_intent_id, a.created_at < now() - interval '1 day' AS old, b.stripe_secret_enc
         FROM invoice_card_attempts a JOIN businesses b ON b.id = a.business_id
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
        await db.query("UPDATE invoice_card_attempts SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending'", [a.id]);
        failed++;
      }
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  return { paid, failed };
}
