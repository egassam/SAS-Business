import type { FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { z } from "zod";
import { brandPalette, can, formatCents, surchargeLabel } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { publicBase } from "../intake-links.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { payLaterByCard } from "../later-charges.js";
import { loadSurcharge, quoteView, surchargeForCard, surchargeRefused } from "../surcharge.js";

/**
 * In-person card payments by QR code (owner, 2026-12-08: "QR code on screen", no card reader).
 * At checkout the app shows a QR code for an amount; the client scans it and pays on their own
 * phone through the business's Stripe account. The page shows the business and the amount only
 * (no client, no services); Stripe gets the amount and our id. Once paid, checkout puts the
 * payment on the sale. A payment that never reaches a sale is refunded from checkout.
 */

type Q = { query: Db["query"] };
type Done = { status: "paid" } | { status: "action"; clientSecret: string } | { status: "failed"; message: string };

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

/** Records a succeeded payment on its request, once. */
async function settle(db: Db, crypto: FieldCrypto, requestId: string, intent: StripeIntent): Promise<Done> {
  if (intent.status === "requires_action" && intent.client_secret) return { status: "action", clientSecret: intent.client_secret };
  if (intent.status !== "succeeded") {
    if (["canceled", "requires_payment_method"].includes(intent.status)) {
      // The card didn't go through: the client can try another card.
      await db.query("UPDATE card_requests SET status = 'open', payment_intent_id = NULL, paying_since = NULL WHERE id = $1 AND status = 'paying' AND payment_intent_id = $2", [requestId, intent.id]);
    }
    return { status: "failed", message: intent.last_payment_error?.message ?? "The card wasn't charged. Please try again or use another card." };
  }
  const r = await db.query<{ business_id: string; amount_cents: number; fee_cents: number }>(
    "UPDATE card_requests SET status = 'paid', paid_at = now() WHERE id = $1 AND status = 'paying' AND payment_intent_id = $2 RETURNING business_id, amount_cents, fee_cents",
    [requestId, intent.id],
  );
  const row = r.rows[0];
  if (row) {
    await recordAudit(db, { action: "card_request.paid", outcome: "success", actorUserId: null, businessId: row.business_id, resourceType: "card_request", resourceId: requestId, metadata: { amountCents: row.amount_cents, feeCents: row.fee_cents } });
    // A pay link for a card to charge later: that charge is paid now.
    await payLaterByCard(db, crypto, requestId);
  }
  return { status: "paid" };
}

export async function registerCardRequests(app: FastifyInstance, { db, crypto, config, stripe }: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi }): Promise<void> {
  async function seller(req: Parameters<typeof requireMembership>[1], businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "sales:write")) throw new HttpError(403, "forbidden");
    return m;
  }

  async function link(businessId: string, token: string): Promise<string> {
    const base = await publicBase(db, businessId, config.PUBLIC_URL);
    if (!base) throw new HttpError(400, "no_address", "Open the app at the address clients use (not this computer's own address) to show a card QR code.");
    return `${base}/card/${token}`;
  }

  const view = async (r: Record<string, any>, withQr: boolean) => {
    const out: Record<string, unknown> = {
      id: r.id,
      amountCents: r.amount_cents,
      /** The credit card surcharge the client paid on top (credit cards only), and its receipt line. */
      feeCents: r.status === "paid" || r.status === "refunded" ? r.fee_cents : 0,
      feeLabel: r.fee_cents ? surchargeLabel(r.fee_bps) : null,
      status: r.status === "open" && new Date(r.expires_at).getTime() < Date.now() ? "expired" : r.status,
      createdAt: r.created_at,
      saleId: r.sale_id ?? null,
    };
    if (withQr && (r.status === "open" || r.status === "paying")) {
      const url = await link(r.business_id, crypto.decrypt(r.token_enc));
      out.url = url;
      out.svg = await QRCode.toString(url, { type: "svg", margin: 4 });
    }
    return out;
  };

  /** A new QR code for an amount. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/card-requests", async (req, reply) => {
    const m = await seller(req, req.params.id);
    const b = z.object({ amountCents: z.number().int().min(50, "Card payments start at $0.50.").max(10_000_000) }).parse(req.body);
    const biz = (await db.query("SELECT stripe_secret_enc, stripe_publishable_key FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    if (!biz.stripe_secret_enc || !biz.stripe_publishable_key) throw new HttpError(400, "stripe_not_connected", "Connect Stripe first (More, then Sell gift certificates online).");
    const token = randomBytes(24).toString("base64url");
    await link(m.businessId, token); // says so now if there's no address a phone can open
    const r = (
      await db.query("INSERT INTO card_requests (business_id, amount_cents, token_enc, token_lookup, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *", [
        m.businessId, b.amountCents, crypto.encrypt(token), crypto.lookup(token), m.userId,
      ])
    ).rows[0];
    await recordAudit(db, { action: "card_request.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "card_request", resourceId: r.id, ip: req.ip, metadata: { amountCents: b.amountCents } });
    return reply.status(201).send(await view(r, true));
  });

  /**
   * Card payments not on a sale yet (paid, or still at the client's phone), newest first. A pay link for a card
   * to charge later shows only if it was paid after the charge was already paid another way (to give it back).
   */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/card-requests", async (req) => {
    const m = await seller(req, req.params.id);
    const rows = (
      await db.query(
        `SELECT * FROM card_requests WHERE business_id = $1 AND sale_id IS NULL AND status IN ('paid','paying') AND created_at > now() - interval '30 days'
            AND (later_charge_id IS NULL OR status = 'paid') ORDER BY created_at DESC LIMIT 20`,
        [m.businessId],
      )
    ).rows;
    return { requests: await Promise.all(rows.map((r) => view(r, false))) };
  });

  async function own(businessId: string, requestId: string) {
    const id = z.uuid().safeParse(requestId);
    if (!id.success) throw new HttpError(404, "not_found");
    const r = (await db.query("SELECT * FROM card_requests WHERE id = $1 AND business_id = $2", [id.data, businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    return r;
  }

  /** Checkout asks every few seconds until the client has paid. */
  app.get<{ Params: { id: string; requestId: string } }>("/api/businesses/:id/card-requests/:requestId", async (req) => {
    const m = await seller(req, req.params.id);
    return view(await own(m.businessId, req.params.requestId), true);
  });

  /** Stops a QR code before it's paid, or gives a payment that never reached a sale back through Stripe. */
  app.post<{ Params: { id: string; requestId: string } }>("/api/businesses/:id/card-requests/:requestId/cancel", async (req) => {
    const m = await seller(req, req.params.id);
    const r = await own(m.businessId, req.params.requestId);
    if (r.status === "open") {
      const done = await db.query("UPDATE card_requests SET status = 'canceled' WHERE id = $1 AND status = 'open'", [r.id]);
      if (done.rowCount) {
        await recordAudit(db, { action: "card_request.cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "card_request", resourceId: r.id, ip: req.ip });
        return { status: "canceled" };
      }
      return view(await own(m.businessId, r.id), false);
    }
    if (r.status === "paying") throw new HttpError(409, "paying", "The client is paying right now. Wait a moment, then try again.");
    if (r.status !== "paid") return { status: r.status };
    if (r.sale_id) throw new HttpError(409, "on_sale", "This payment is on a sale: refund it from the receipt.");
    const secret = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0].stripe_secret_enc;
    if (!secret) throw new HttpError(400, "stripe_not_connected", "Connect Stripe first (More, then Sell gift certificates online).");
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const locked = (await c.query("SELECT status, sale_id FROM card_requests WHERE id = $1 FOR UPDATE", [r.id])).rows[0];
      if (locked.status !== "paid" || locked.sale_id) throw new HttpError(409, "changed", "This payment changed. Reload the page.");
      let refund: { id: string; status: string };
      try {
        refund = await stripe.refund(crypto.decrypt(secret), { paymentIntentId: r.payment_intent_id, orderId: r.id, idempotencyKey: `card-request-refund-${r.id}` });
      } catch (err) {
        if (err instanceof StripeError) throw new HttpError(400, "stripe_refused", `Stripe didn't refund it: ${err.message}`);
        throw err;
      }
      if (refund.status === "failed" || refund.status === "canceled") throw new HttpError(400, "stripe_refused", "Stripe couldn't refund this card. Check the payment in your Stripe account.");
      await c.query("UPDATE card_requests SET status = 'refunded', stripe_refund_id = $2 WHERE id = $1", [r.id, refund.id]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    await recordAudit(db, { action: "card_request.refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "card_request", resourceId: r.id, ip: req.ip, metadata: { amountCents: r.amount_cents } });
    return { status: "refunded" };
  });

  // ---- The client's phone -------------------------------------------------------------------

  async function byToken(q: Q, token: string, lock = false) {
    const gone = new HttpError(404, "not_found", "This payment code isn't valid. Ask for a new one.");
    if (!TOKEN.test(token)) throw gone;
    const r = (
      await q.query(
        `SELECT r.*, b.name, b.display_name, b.brand_color, b.logo_mime, b.logo_version, b.booking_slug, b.contact_phone, b.phone_contact, b.closed_at, b.stripe_secret_enc, b.stripe_publishable_key
           FROM card_requests r JOIN businesses b ON b.id = r.business_id WHERE r.token_lookup = $1 ${lock ? "FOR UPDATE OF r" : ""}`,
        [crypto.lookup(token)],
      )
    ).rows[0];
    if (!r || r.closed_at) throw gone;
    return r;
  }
  const state = (r: { status: string; expires_at: string }) => (r.status === "open" && new Date(r.expires_at).getTime() < Date.now() ? "expired" : r.status);

  app.get<{ Params: { token: string } }>("/api/card/:token", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const r = await byToken(db, req.params.token);
    const s = state(r);
    const surcharge = await loadSurcharge(db, r.business_id);
    return {
      business: r.display_name || r.name,
      palette: r.brand_color ? brandPalette(r.brand_color) : null,
      logoUrl: r.logo_mime && r.booking_slug ? `/api/book/${r.booking_slug}/logo?v=${r.logo_version}` : null,
      phone: r.contact_phone ?? "",
      phoneVia: r.phone_contact,
      amountCents: r.amount_cents,
      /** The credit card surcharge charged today (0 before its start date), and the notice to show. */
      feeBps: surcharge.bpsToday,
      surchargeNotice: surcharge.notice,
      status: s === "refunded" ? "canceled" : s,
      publishableKey: s === "open" && r.stripe_secret_enc ? r.stripe_publishable_key : null,
    };
  });

  const cardToken = z.string().regex(/^ctoken_[A-Za-z0-9_]+$/, "Enter your card details again.");
  /** The surcharge for this card (credit cards only), from the rate charged today. */
  async function feeFor(r: any, tokenId: string) {
    const bps = (await loadSurcharge(db, r.business_id)).bpsToday;
    if (!r.stripe_secret_enc) return { bps, feeCents: 0 };
    return { bps, feeCents: await surchargeForCard(stripe, crypto.decrypt(r.stripe_secret_enc), tokenId, r.amount_cents, bps) };
  }

  /** Once the card is entered: what it costs with this card, shown before Pay. */
  app.post<{ Params: { token: string } }>("/api/card/:token/quote", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const body = z.object({ confirmationTokenId: cardToken }).parse(req.body);
    const r = await byToken(db, req.params.token);
    if (state(r) !== "open") throw new HttpError(409, "closed", "This payment code was canceled, paid or is too old. Ask for a new one.");
    const { bps, feeCents } = await feeFor(r, body.confirmationTokenId);
    return quoteView(r.amount_cents, feeCents, bps);
  });

  app.post<{ Params: { token: string } }>("/api/card/:token", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ confirmationTokenId: cardToken, expectedTotalCents: z.number().int().min(1).optional() }).parse(req.body);
    // The surcharge for this card, checked against the total the client saw.
    const fee = await feeFor(await byToken(db, req.params.token), body.confirmationTokenId);
    // Claim the request for this card: one payment, and only while it's open.
    const c = await db.connect();
    let r: any;
    try {
      await c.query("BEGIN");
      r = await byToken(c, req.params.token, true);
      const s = state(r);
      if (s === "paid" || s === "paying") throw new HttpError(409, "paid", s === "paid" ? "This is already paid. Thank you!" : "A card payment for this is being finished. Wait a moment and reload this page.");
      if (s !== "open") throw new HttpError(409, "closed", "This payment code was canceled or is too old. Ask for a new one.");
      if (!r.stripe_secret_enc) throw new HttpError(400, "cards_off", "This business isn't taking card payments right now.");
      const total = r.amount_cents + fee.feeCents;
      if (fee.feeCents > 0 && body.expectedTotalCents !== total) throw new HttpError(409, "total_changed", `The total with this card is ${formatCents(total)}. Check it and pay again.`);
      await c.query("UPDATE card_requests SET status = 'paying', paying_since = now(), fee_cents = $2, fee_bps = $3 WHERE id = $1", [r.id, fee.feeCents, fee.feeCents ? fee.bps : 0]);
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
      intent = await stripe.charge(crypto.decrypt(r.stripe_secret_enc), {
        amountCents: r.amount_cents + fee.feeCents,
        confirmationTokenId: body.confirmationTokenId,
        surchargeCents: fee.feeCents,
        returnUrl: `${base}/card/${encodeURIComponent(req.params.token)}`,
        orderId: r.id,
        // A card token pays once: a double click never charges twice.
        idempotencyKey: `card-${createHash("sha256").update(body.confirmationTokenId).digest("hex").slice(0, 40)}`,
      });
    } catch (err) {
      await db.query("UPDATE card_requests SET status = 'open', paying_since = NULL WHERE id = $1 AND status = 'paying' AND payment_intent_id IS NULL", [r.id]);
      await recordAudit(db, { action: "card_request.paid", outcome: "failure", actorUserId: null, businessId: r.business_id, resourceType: "card_request", resourceId: r.id, ip: req.ip });
      if (err instanceof StripeError && err.type === "card_error") throw new HttpError(402, "card_declined", err.message);
      const refused = surchargeRefused(err, fee.feeCents);
      if (refused) throw refused;
      throw new HttpError(502, "stripe_unavailable", "The payment didn't go through. Your card wasn't charged. Please try again.");
    }
    await db.query("UPDATE card_requests SET payment_intent_id = $2 WHERE id = $1 AND status = 'paying' AND payment_intent_id IS NULL", [r.id, intent.id]);
    const done = await settle(db, crypto, r.id, intent);
    if (done.status === "failed") await recordAudit(db, { action: "card_request.paid", outcome: "failure", actorUserId: null, businessId: r.business_id, resourceType: "card_request", resourceId: r.id, ip: req.ip });
    reply.code(done.status === "paid" ? 201 : 200);
    return done;
  });

  /** After the bank's check (3-D Secure), the page asks again. */
  app.post<{ Params: { token: string } }>("/api/card/:token/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const r = await byToken(db, req.params.token);
    if (r.status === "paid") return { status: "paid" };
    if (r.status !== "paying" || !r.payment_intent_id || !r.stripe_secret_enc) throw new HttpError(409, "closed", "This payment code was canceled or is too old. Ask for a new one.");
    return settle(db, crypto, r.id, await stripe.intent(crypto.decrypt(r.stripe_secret_enc), r.payment_intent_id));
  });
}

/** The background check: finishes payments whose client left during the bank's check, and frees ones that failed. */
export async function checkWaitingCardRequests(db: Db, crypto: FieldCrypto, stripe: StripeApi): Promise<{ paid: number; failed: number }> {
  const waiting = (
    await db.query(
      `SELECT r.id, r.payment_intent_id, r.paying_since < now() - interval '1 day' AS old, b.stripe_secret_enc
         FROM card_requests r JOIN businesses b ON b.id = r.business_id
        WHERE r.status = 'paying' AND r.paying_since < now() - interval '2 minutes' AND b.stripe_secret_enc IS NOT NULL ORDER BY r.paying_since LIMIT 50`,
    )
  ).rows;
  let paid = 0;
  let failed = 0;
  for (const a of waiting) {
    try {
      if (!a.payment_intent_id) {
        // Stripe never answered: nothing was charged under our id that we know of; let the client try again.
        if (a.old) await db.query("UPDATE card_requests SET status = 'open', paying_since = NULL WHERE id = $1 AND status = 'paying' AND payment_intent_id IS NULL", [a.id]);
        continue;
      }
      const intent = await stripe.intent(crypto.decrypt(a.stripe_secret_enc), a.payment_intent_id);
      if (intent.status === "succeeded") {
        await settle(db, crypto, a.id, intent);
        paid++;
      } else if (["canceled", "requires_payment_method"].includes(intent.status) || a.old) {
        await db.query("UPDATE card_requests SET status = 'open', payment_intent_id = NULL, paying_since = NULL WHERE id = $1 AND status = 'paying'", [a.id]);
        failed++;
      }
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  return { paid, failed };
}

/** The surcharge lines for the QR payments on a sale (the server adds them; checkout can't type them in). */
export async function cardSurchargeLines(c: Q, businessId: string, requestIds: string[]): Promise<Array<{ kind: "surcharge"; name: string; unitCents: number; quantity: number; taxable: false }>> {
  if (!requestIds.length) return [];
  const rows = (await c.query("SELECT fee_cents, fee_bps FROM card_requests WHERE id = ANY($1) AND business_id = $2 AND status = 'paid' AND fee_cents > 0", [requestIds, businessId])).rows;
  return rows.map((r) => ({ kind: "surcharge" as const, name: surchargeLabel(r.fee_bps), unitCents: r.fee_cents, quantity: 1, taxable: false as const }));
}

/**
 * Puts a paid QR payment on a sale (inside the sale's transaction): it must be this business's,
 * paid, not on another sale, and for exactly this amount (with any surcharge the client paid).
 */
export async function useCardRequest(c: Q, p: { businessId: string; requestId: string; saleId: string; amountCents: number }): Promise<void> {
  const r = (await c.query("SELECT status, amount_cents, fee_cents, sale_id FROM card_requests WHERE id = $1 AND business_id = $2 FOR UPDATE", [p.requestId, p.businessId])).rows[0];
  if (!r) throw new HttpError(400, "invalid_input", "That card payment isn't from this business.");
  if (r.sale_id) throw new HttpError(409, "card_used", "That card payment is already on another sale.");
  if (r.status !== "paid") throw new HttpError(400, "card_not_paid", "The client hasn't finished paying by card yet.");
  if (r.amount_cents + r.fee_cents !== p.amountCents) throw new HttpError(400, "invalid_input", "The card payment's amount doesn't match.");
  await c.query("UPDATE card_requests SET sale_id = $2 WHERE id = $1", [p.requestId, p.saleId]);
}
