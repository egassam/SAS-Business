import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  GIFT_DESIGN_IDS,
  giftDesignInfo,
  brandPalette,
  surchargeLabel,
  formatCents,
  giftExpiresOn,
  giftExpireYears,
  newGiftCode,
  utcToZoned,
  zonedToUtc,
  type GiftDesign,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import { syncGift, syncSale } from "../ledger.js";
import type { Db } from "../db.js";
import { mailSettings, sendClientMail } from "../email.js";
import { sendGiftEmail } from "../gifts.js";
import { portalSessions } from "../portal-session.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { loadSurcharge, quoteView, surchargeForCard, surchargeRefused } from "../surcharge.js";

/** The receipt line; orders from before 2026-12-11 kept no rate. */
const feeName = (bps: number) => (bps ? surchargeLabel(bps) : "Credit card surcharge");

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A buyer can email the same gift again this many times a day (the first one counts). */
const GIFT_SENDS_A_DAY = 3;
const MAX_AMOUNTS = 8;
const cents = z.number().int().min(500, "Make each amount at least $5.").max(100_000_000);

/** What the buyer filled in, kept encrypted on the order until the certificate exists. */
interface OrderDetails {
  recipientName: string;
  recipientEmail: string;
  fromName: string;
  buyerEmail: string;
  message: string;
  design: GiftDesign;
  goodFor: string;
  deliver: "recipient" | "me";
  /** The day to email it (the business's date); empty: right away. */
  deliverOn: string;
}

/**
 * Selling gift certificates online (owner, 2026-12-07). The owner connects their own Stripe
 * account and chooses the amounts; buyers pay on a public page, by card, through Stripe's own form.
 * A card fee (credit cards only, at most 3%) can be passed on to the buyer, shown before paying.
 */
export async function registerOnlineGifts(app: FastifyInstance, { db, crypto, config, stripe }: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi }): Promise<void> {
  const { settle, paidView } = giftOrderBook(db, crypto);
  const portal = portalSessions({ db, crypto });
  // ---- The owner's settings ----------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/online-gifts", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (
      await db.query(
        `SELECT booking_slug, stripe_publishable_key, stripe_secret_enc, online_gifts_enabled, online_gift_amounts, online_gift_min_cents, online_gift_max_cents,
                online_gift_services, card_fee_bps, email_from_address FROM businesses WHERE id = $1`,
        [m.businessId],
      )
    ).rows[0];
    return {
      stripeConnected: !!b.stripe_secret_enc && !!b.stripe_publishable_key,
      publishableKey: b.stripe_publishable_key ?? "",
      enabled: b.online_gifts_enabled,
      amountsCents: b.online_gift_amounts,
      minCents: b.online_gift_min_cents,
      maxCents: b.online_gift_max_cents,
      services: b.online_gift_services,
      feeBps: b.card_fee_bps,
      pagePath: b.booking_slug ? `/gift/${b.booking_slug}` : null,
      emailReady: !!b.email_from_address,
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/online-gifts", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const s = z
      .object({
        enabled: z.boolean(),
        amountsCents: z.array(cents).max(MAX_AMOUNTS, `Choose at most ${MAX_AMOUNTS} amounts.`),
        minCents: cents.nullable(),
        maxCents: cents.nullable(),
        services: z.boolean(),
      })
      .parse(req.body);
    if ((s.minCents === null) !== (s.maxCents === null)) throw new HttpError(400, "invalid_input", "Enter both the lowest and highest amount, or neither.");
    if (s.minCents !== null && s.maxCents !== null && s.minCents > s.maxCents) throw new HttpError(400, "invalid_input", "The lowest amount is more than the highest.");
    const amounts = [...new Set(s.amountsCents)].sort((a, b) => a - b);
    const b = (await db.query("SELECT booking_slug, stripe_secret_enc, email_from_address FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    if (s.enabled) {
      if (!b.stripe_secret_enc) throw new HttpError(400, "invalid_input", "Connect your Stripe account first.");
      if (!b.booking_slug) throw new HttpError(400, "invalid_input", "Choose your online booking page name first (More, Online booking): the gift certificate page uses it.");
      if (!b.email_from_address) throw new HttpError(400, "invalid_input", "Set up email first (More, Email and reminders): certificates bought online are emailed.");
      if (!amounts.length && s.minCents === null && !s.services) throw new HttpError(400, "invalid_input", "Choose at least one way to buy: set amounts, any amount, or services.");
    }
    await db.query(
      `UPDATE businesses SET online_gifts_enabled = $2, online_gift_amounts = $3, online_gift_min_cents = $4, online_gift_max_cents = $5, online_gift_services = $6 WHERE id = $1`,
      [m.businessId, s.enabled, amounts, s.minCents, s.maxCents, s.services],
    );
    await recordAudit(db, { action: "online_gifts.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { enabled: s.enabled } });
    return { ok: true };
  });

  /** Connects the business's own Stripe account (the keys from Stripe's Developers, API keys page). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/stripe", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const k = z
      .object({
        publishableKey: z.string().trim().regex(/^pk_(live|test)_[A-Za-z0-9]+$/, "The publishable key starts with pk_live_."),
        secretKey: z.string().trim().regex(/^(sk|rk)_(live|test)_[A-Za-z0-9]+$/, "The secret key starts with sk_live_ (or rk_live_ for a restricted key)."),
      })
      .parse(req.body);
    if (k.publishableKey.split("_")[1] !== k.secretKey.split("_")[1]) throw new HttpError(400, "invalid_input", "Use both live keys, or both test keys.");
    try {
      await stripe.checkKey(k.secretKey);
    } catch (err) {
      await recordAudit(db, { action: "stripe.connect", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
      throw new HttpError(400, "stripe_key", err instanceof StripeError && err.status === 401 ? "Stripe didn't accept that secret key. Copy it again from Stripe." : "Couldn't reach Stripe to check the key. Please try again.");
    }
    await db.query("UPDATE businesses SET stripe_publishable_key = $2, stripe_secret_enc = $3 WHERE id = $1", [m.businessId, k.publishableKey, crypto.encrypt(k.secretKey)]);
    await recordAudit(db, { action: "stripe.connect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { live: k.secretKey.includes("_live_") } });
    return { ok: true };
  });

  /**
   * Refunds an online gift certificate order in one step (owners and admins): the whole payment goes
   * back to the card through Stripe, the refund is recorded on the sale, and the certificate is voided.
   * Only while none of the certificate has been used and nothing of the sale was refunded by hand.
   */
  app.post<{ Params: { id: string; saleId: string } }>("/api/businesses/:id/sales/:saleId/refund-online-order", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const saleId = z.uuid().parse(req.params.saleId);
    const b = (await db.query("SELECT stripe_secret_enc, timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const o = (await c.query("SELECT * FROM online_gift_orders WHERE sale_id = $1 AND business_id = $2 FOR UPDATE", [saleId, m.businessId])).rows[0];
      if (!o) throw new HttpError(404, "not_found", "This sale isn't an online gift certificate order.");
      if (o.refunded_at) throw new HttpError(409, "already_refunded", "This order was already refunded.");
      const problem = await onlineOrderProblem(c, o);
      if (problem) throw new HttpError(409, "not_refundable", problem);
      if (!b.stripe_secret_enc) throw new HttpError(400, "invalid_input", "Connect your Stripe account first (More, Sell gift certificates online).");
      let refund: { id: string | null; status: string };
      let alreadyInStripe = false;
      try {
        refund = await stripe.refund(crypto.decrypt(b.stripe_secret_enc), { paymentIntentId: o.payment_intent_id, orderId: o.id, idempotencyKey: `refund-${o.id}` });
      } catch (err) {
        // Refunded in the Stripe dashboard already: the money is back on the card, so record it here too.
        if (err instanceof StripeError && err.code === "charge_already_refunded") {
          refund = { id: null, status: "succeeded" };
          alreadyInStripe = true;
        } else if (err instanceof StripeError) {
          const other = err.status === 404 ? " It may have been paid with your other Stripe keys (test or live): connect those keys, refund, then switch back." : "";
          throw new HttpError(400, "stripe_refused", `Stripe didn't refund it: ${err.message}${other}`);
        } else {
          throw err;
        }
      }
      if (refund.status === "failed" || refund.status === "canceled") throw new HttpError(400, "stripe_refused", "Stripe couldn't refund this card. Check the payment in your Stripe account.");
      const total = o.amount_cents + o.fee_cents;
      const today = utcToZoned(Date.now(), b.timezone).date;
      await c.query("INSERT INTO sale_refunds (sale_id, method, amount_cents, reason_enc, refund_date, created_by) VALUES ($1,'card_online',$2,$3,$4,$5)", [
        saleId, total, crypto.encrypt(alreadyInStripe ? "Online order already refunded in Stripe" : "Online order refunded through Stripe"), today, m.userId,
      ]);
      // A certificate voided earlier with nothing given back stays void from that day.
      await c.query(
        "UPDATE gift_certificates SET voided_at = COALESCE(voided_at, now()), voided_date = COALESCE(voided_date, $2), void_refund_cents = 0, voided_by_order_refund = true WHERE id = $1",
        [o.gift_id, today],
      );
      await c.query("UPDATE online_gift_orders SET refunded_at = now(), stripe_refund_id = $2 WHERE id = $1", [o.id, refund.id]);
      await syncSale(c, crypto, m.businessId, saleId, m.userId);
      await c.query("COMMIT");
      await recordAudit(db, { action: "online_gift.refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "online_gift_order", resourceId: o.id, ip: req.ip, metadata: { amountCents: total } });
      return { ok: true, refundedCents: total, alreadyInStripe };
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      if (err instanceof HttpError && err.status !== 404) {
        await recordAudit(db, { action: "online_gift.refund", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip });
      }
      throw err;
    } finally {
      c.release();
    }
  });

  /**
   * Removes a test purchase as if it never happened (owners and admins): the sale, its certificate and the
   * order. Only when Stripe confirms it was a test: the app's keys are live and Stripe has no such payment
   * under them, so no real money was taken. A real payment is refunded with Refund this order instead.
   */
  app.post<{ Params: { id: string; saleId: string } }>("/api/businesses/:id/sales/:saleId/remove-test-order", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const saleId = z.uuid().safeParse(req.params.saleId);
    if (!saleId.success) throw new HttpError(404, "not_found");
    const b = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const o0 = (await db.query("SELECT payment_intent_id FROM online_gift_orders WHERE sale_id = $1 AND business_id = $2", [saleId.data, m.businessId])).rows[0];
    if (!o0) throw new HttpError(404, "not_found", "This sale isn't an online gift certificate order.");
    if (!b.stripe_secret_enc) throw new HttpError(400, "invalid_input", "Connect your live Stripe keys first, so the app can check this payment wasn't real.");
    const secret = crypto.decrypt(b.stripe_secret_enc);
    const notReal = "Stripe has this payment under your keys, so real money was taken. Use Refund this order to give it back.";
    if (!secret.includes("_live_")) throw new HttpError(409, "not_test", "Your app is using Stripe test keys right now, so it can't tell this payment was a test. Connect your live keys, then try again.");
    try {
      await stripe.intent(secret, o0.payment_intent_id);
      throw new HttpError(409, "not_test", notReal);
    } catch (err) {
      if (!(err instanceof StripeError && err.status === 404)) {
        if (err instanceof StripeError) throw new HttpError(400, "stripe_refused", `Stripe couldn't check the payment: ${err.message}`);
        throw err;
      }
    }
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const o = (await c.query("SELECT * FROM online_gift_orders WHERE sale_id = $1 AND business_id = $2 FOR UPDATE", [saleId.data, m.businessId])).rows[0];
      if (!o || o.refunded_at) throw new HttpError(409, "not_test", "This order was already refunded.");
      const used = (await c.query("SELECT COUNT(*)::int AS n FROM gift_redemptions WHERE gift_id = $1", [o.gift_id])).rows[0].n;
      if (used > 0) throw new HttpError(409, "not_test", "The gift certificate from this order was used, so it can't be removed.");
      await c.query("DELETE FROM online_gift_orders WHERE id = $1", [o.id]);
      await c.query("UPDATE email_log SET gift_id = NULL WHERE gift_id = $1", [o.gift_id]);
      await c.query("DELETE FROM gift_certificates WHERE id = $1", [o.gift_id]);
      // Lines, payments and refunds go with the sale.
      await c.query("DELETE FROM sales WHERE id = $1", [saleId.data]);
      await syncSale(c, crypto, m.businessId, saleId.data, m.userId);
      await syncGift(c, crypto, m.businessId, o.gift_id, m.userId);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    await recordAudit(db, { action: "online_gift.remove_test", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId.data, ip: req.ip });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/businesses/:id/stripe", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    await db.query("UPDATE businesses SET stripe_publishable_key = NULL, stripe_secret_enc = NULL, online_gifts_enabled = false WHERE id = $1", [m.businessId]);
    await recordAudit(db, { action: "stripe.disconnect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { ok: true };
  });

  // ---- The public page ---------------------------------------------------------------------
  async function giftBusiness(slug: string) {
    const b = (
      await db.query(
        `SELECT id, name, display_name, brand_color, logo_mime, logo_version, timezone, contact_phone, phone_contact, booking_enabled, stripe_publishable_key, stripe_secret_enc,
                online_gift_amounts, online_gift_min_cents, online_gift_max_cents, online_gift_services, card_fee_bps, state, gift_expire_years
           FROM businesses WHERE booking_slug = $1 AND online_gifts_enabled AND stripe_secret_enc IS NOT NULL AND closed_at IS NULL`,
        [slug],
      )
    ).rows[0];
    if (!b) throw new HttpError(404, "not_found", "Gift certificates aren't sold online here.");
    return b;
  }
  const giftServices = async (b: { id: string; online_gift_services: boolean }) =>
    b.online_gift_services
      ? (await db.query<{ id: string; name: string; price_cents: number }>("SELECT id, name, price_cents FROM services WHERE business_id = $1 AND active AND bookable AND price_cents > 0 ORDER BY duration_minutes, name", [b.id])).rows
      : [];

  app.get<{ Params: { slug: string } }>("/api/gift/:slug", async (req) => {
    const b = await giftBusiness(req.params.slug);
    const surcharge = await loadSurcharge(db, b.id);
    return {
      name: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      /** For the live preview of the certificate (the "Brand" design uses it). */
      brandColor: b.brand_color ?? null,
      logoUrl: b.logo_mime ? `/api/book/${req.params.slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      phoneVia: b.phone_contact,
      today: utcToZoned(Date.now(), b.timezone).date,
      /** Years after purchase a certificate expires (shown before buying), or null when it never does. */
      expireYears: giftExpireYears(b.state, b.gift_expire_years),
      amountsCents: b.online_gift_amounts,
      minCents: b.online_gift_min_cents,
      maxCents: b.online_gift_max_cents,
      services: (await giftServices(b)).map((s) => ({ id: s.id, name: s.name, priceCents: s.price_cents })),
      /** The credit card surcharge charged today (0 before its start date), and the notice to show. */
      feeBps: surcharge.bpsToday,
      surchargeNotice: surcharge.notice,
      publishableKey: b.stripe_publishable_key,
      bookingPath: b.booking_enabled ? `/book/${req.params.slug}` : null,
    };
  });

  const choice = z.union([z.object({ amountCents: cents }), z.object({ serviceId: z.uuid() })]);
  /** The certificate's value (and what it's good for), checked against what the owner offers. */
  async function valueOf(b: Awaited<ReturnType<typeof giftBusiness>>, c: z.infer<typeof choice>): Promise<{ cents: number; goodFor: string }> {
    if ("serviceId" in c) {
      const s = (await giftServices(b)).find((x) => x.id === c.serviceId);
      if (!s) throw new HttpError(400, "invalid_input", "That service isn't offered as a gift certificate.");
      return { cents: s.price_cents, goodFor: s.name.slice(0, 80) };
    }
    const inRange = b.online_gift_min_cents !== null && c.amountCents >= b.online_gift_min_cents && c.amountCents <= b.online_gift_max_cents;
    if (!b.online_gift_amounts.includes(c.amountCents) && !inRange) {
      throw new HttpError(
        400,
        "invalid_input",
        b.online_gift_min_cents !== null ? `Choose an amount from ${formatCents(b.online_gift_min_cents)} to ${formatCents(b.online_gift_max_cents)}.` : "Choose one of the amounts.",
      );
    }
    return { cents: c.amountCents, goodFor: "" };
  }

  /** Stripe's form made a token for the card: the credit card surcharge for it, and the rate. */
  async function feeFor(b: Awaited<ReturnType<typeof giftBusiness>>, tokenId: string, amount: number) {
    const bps = (await loadSurcharge(db, b.id)).bpsToday;
    return { bps, feeCents: await surchargeForCard(stripe, crypto.decrypt(b.stripe_secret_enc), tokenId, amount, bps) };
  }
  const token = z.string().regex(/^ctoken_[A-Za-z0-9]+$/);

  app.post<{ Params: { slug: string } }>("/api/gift/:slug/quote", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const b = await giftBusiness(req.params.slug);
    const q = z.object({ confirmationTokenId: token, choice }).parse(req.body);
    const value = await valueOf(b, q.choice);
    const { bps, feeCents } = await feeFor(b, q.confirmationTokenId, value.cents);
    return quoteView(value.cents, feeCents, bps);
  });

  type Buy = FastifyRequest<{ Params: { slug: string } }>;
  const buyLimit = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
  app.post<{ Params: { slug: string } }>("/api/gift/:slug/buy", buyLimit, (req, reply) => buy(req, reply, false));
  /** Signed in to the client portal: the sale goes on the buyer's own record (owner, 2026-12-23). The From name and the receipt's email are for this gift only. */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/gift-buy", buyLimit, (req, reply) => buy(req, reply, true));

  async function buy(req: Buy, reply: FastifyReply, signedIn: boolean) {
    const b = await giftBusiness(req.params.slug);
    const body = z
      .object({
        confirmationTokenId: token,
        choice,
        recipientName: z.string().trim().min(1, "Enter who the gift certificate is for.").max(80),
        recipientEmail: z.union([z.literal(""), z.email().max(254)]).default(""),
        fromName: z.string().trim().min(1, "Enter your name.").max(80),
        buyerEmail: z.email("Enter your email.").max(254),
        message: z.string().trim().max(300).default(""),
        design: z.enum(GIFT_DESIGN_IDS as [GiftDesign, ...GiftDesign[]]).default("classic"),
        deliver: z.enum(["recipient", "me"]),
        deliverOn: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).default(""),
        /** The total the buyer saw; if it no longer matches, nothing is charged. */
        expectedTotalCents: z.number().int().min(1),
        /** Left empty by people; filled in by form-filling robots. */
        website: z.string().max(200).optional(),
      })
      .parse(req.body);
    if (body.website) throw new HttpError(400, "invalid_input", "Please try again.");
    const clientId = signedIn ? (await portal.bookingClient(req, req.params.slug, b.id, z.object({ clientId: z.uuid() }).parse(req.body).clientId)).id : null;
    if (body.deliver === "recipient" && !body.recipientEmail) throw new HttpError(400, "invalid_input", "Enter the recipient's email, or choose to have it emailed to you.");
    const today = utcToZoned(Date.now(), b.timezone).date;
    if (body.deliverOn && (body.deliverOn < today || Date.parse(body.deliverOn) > Date.parse(today) + 366 * 86_400_000)) {
      throw new HttpError(400, "invalid_input", "Choose a delivery date from today to a year from now.");
    }
    const value = await valueOf(b, body.choice);
    const { bps: feeBps, feeCents } = await feeFor(b, body.confirmationTokenId, value.cents);
    const total = value.cents + feeCents;
    if (total !== body.expectedTotalCents) throw new HttpError(409, "total_changed", `The total is now ${formatCents(total)}. Check it and pay again.`);

    const details: OrderDetails = {
      recipientName: body.recipientName,
      recipientEmail: body.deliver === "me" ? body.buyerEmail : body.recipientEmail,
      fromName: body.fromName,
      buyerEmail: body.buyerEmail,
      message: body.message,
      design: body.design,
      goodFor: value.goodFor,
      deliver: body.deliver,
      deliverOn: body.deliver === "recipient" && body.deliverOn > today ? body.deliverOn : "",
    };
    const orderId = (
      await db.query<{ id: string }>("INSERT INTO online_gift_orders (business_id, amount_cents, fee_cents, fee_bps, details_enc, client_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [
        b.id, value.cents, feeCents, feeCents ? feeBps : 0, crypto.encrypt(JSON.stringify(details)), clientId,
      ])
    ).rows[0]!.id;
    const base = config.PUBLIC_URL ?? `${req.protocol}://${req.host}`;
    let intent: StripeIntent;
    try {
      intent = await stripe.charge(crypto.decrypt(b.stripe_secret_enc), {
        amountCents: total,
        confirmationTokenId: body.confirmationTokenId,
        returnUrl: `${base}/gift/${encodeURIComponent(req.params.slug)}?order=${orderId}`,
        orderId,
        // A token pays once: the same token never charges twice, even on a double click.
        idempotencyKey: `gift-${createHash("sha256").update(body.confirmationTokenId).digest("hex").slice(0, 40)}`,
        surchargeCents: feeCents,
      });
    } catch (err) {
      await db.query("UPDATE online_gift_orders SET status = 'failed' WHERE id = $1", [orderId]);
      await recordAudit(db, { action: "online_gift.pay", outcome: "failure", actorUserId: null, businessId: b.id, resourceType: "online_gift_order", resourceId: orderId, ip: req.ip });
      if (err instanceof StripeError && err.type === "card_error") throw new HttpError(402, "card_declined", err.message);
      // Stripe wouldn't take the surcharge on this card (its own check): nothing was charged.
      const refused = surchargeRefused(err, feeCents);
      if (refused) throw refused;
      throw new HttpError(502, "stripe_unavailable", "The payment didn't go through. Your card wasn't charged. Please try again.");
    }
    // A double click: Stripe answers with the first payment, so the first order is the one.
    const claimed = await db
      .query("UPDATE online_gift_orders SET payment_intent_id = $2 WHERE id = $1", [orderId, intent.id])
      .then(() => true)
      .catch((err: { code?: string }) => {
        if (err.code !== "23505") throw err; // unique: another order already has this payment
        return false;
      });
    const first = claimed ? null : (await db.query<{ id: string }>("SELECT id FROM online_gift_orders WHERE payment_intent_id = $1 AND business_id = $2", [intent.id, b.id])).rows[0];
    if (!claimed) await db.query("DELETE FROM online_gift_orders WHERE id = $1", [orderId]);
    if (!claimed && !first) throw new HttpError(409, "conflict", "Please try again.");
    const result = await settle(b.id, first?.id ?? orderId, intent);
    reply.code(result.status === "paid" ? 201 : 200);
    return result;
  }

  /** After the bank's check (3-D Secure), the page asks again: the order is finished once Stripe says it's paid. */
  app.post<{ Params: { slug: string; orderId: string } }>("/api/gift/:slug/orders/:orderId/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const b = await giftBusiness(req.params.slug);
    const orderId = z.uuid().safeParse(req.params.orderId);
    if (!orderId.success) throw new HttpError(404, "not_found");
    const o = (await db.query("SELECT payment_intent_id, status FROM online_gift_orders WHERE id = $1 AND business_id = $2", [orderId.data, b.id])).rows[0];
    if (!o || !o.payment_intent_id) throw new HttpError(404, "not_found");
    if (o.status === "paid") return { status: "paid" as const, ...(await paidView(orderId.data)) };
    let intent: StripeIntent;
    try {
      intent = await stripe.intent(crypto.decrypt(b.stripe_secret_enc), o.payment_intent_id);
    } catch {
      throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Please try again.");
    }
    return settle(b.id, orderId.data, intent);
  });

  // ---- In the client portal (owner, 2026-12-23) --------------------------------------------------
  type Bought = {
    id: string; client_id: string; amount_cents: number; details_enc: string; created_date: string; refunded_at: Date | null; voided_at: Date | null; expires_on: string | null;
    delivered_at: Date | null; recipient_email_enc: string | null;
  };
  /** Gift certificates the portal's signed-in clients bought here, newest first. */
  const boughtBy = async (businessId: string, clientIds: string[], giftId?: string) =>
    (
      await db.query<Bought>(
        `SELECT g.id, o.client_id, o.amount_cents, o.details_enc, g.created_date, o.refunded_at, g.voided_at, g.expires_on, g.delivered_at, g.recipient_email_enc
           FROM online_gift_orders o JOIN gift_certificates g ON g.id = o.gift_id
          WHERE o.business_id = $1 AND o.client_id = ANY($2) AND o.status = 'paid' AND ($3::uuid IS NULL OR g.id = $3) ORDER BY o.created_at DESC LIMIT 50`,
        [businessId, clientIds, giftId ?? null],
      )
    ).rows;

  /** What the buyer sees: who it's for and whether it was sent. Never the code, or what was spent from it. */
  function boughtView(g: Bought, timezone: string) {
    const d = JSON.parse(crypto.decrypt(g.details_enc)) as OrderDetails;
    const today = utcToZoned(Date.now(), timezone).date;
    const state = g.refunded_at ? "refunded" : g.voided_at ? "void" : g.expires_on && g.expires_on < today ? "expired" : g.delivered_at ? "sent" : d.deliverOn && d.deliverOn > today ? "scheduled" : "waiting";
    // The team may have changed the address since: the buyer is shown only what they typed.
    const now = g.recipient_email_enc ? crypto.decrypt(g.recipient_email_enc) : "";
    return {
      id: g.id, clientId: g.client_id, boughtOn: g.created_date, recipient: d.recipientName, goodFor: d.goodFor, amountCents: g.amount_cents, state, deliverOn: d.deliverOn,
      sentOn: g.delivered_at ? utcToZoned(g.delivered_at.getTime(), timezone).date : null, toBuyer: d.deliver === "me", email: now === d.recipientEmail ? now : null,
      canSend: state === "sent" || state === "waiting",
    };
  }

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/gifts", async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    const gifts = (await boughtBy(b.id, s.clients.map((c) => c.id))).map((g) => boughtView(g, b.timezone));
    if (gifts.length) await recordAudit(db, { action: "portal.gifts_view", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: s.clients[0]!.id, ip: req.ip, metadata: { gifts: gifts.length } });
    return { gifts };
  });

  /** Emails a gift they bought again, to the address it was for. */
  app.post<{ Params: { slug: string; giftId: string } }>("/api/portal/:slug/gifts/:giftId/send", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    const giftId = z.uuid().safeParse(req.params.giftId);
    const g = giftId.success ? (await boughtBy(b.id, s.clients.map((c) => c.id), giftId.data))[0] : undefined;
    if (!g) throw new HttpError(404, "not_found");
    if (!boughtView(g, b.timezone).canSend) throw new HttpError(409, "cannot_send", "This gift certificate can't be sent now. Reload the page to see why.");
    const sent = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM email_log WHERE gift_id = $1 AND kind = 'gift' AND status = 'sent' AND sent_at > now() - interval '1 day'", [g.id])).rows[0]!.n;
    if (sent >= GIFT_SENDS_A_DAY) throw new HttpError(429, "sent_enough", `It was already emailed ${GIFT_SENDS_A_DAY} times in the last day. Ask them to check their spam folder, or contact ${b.name}.`);
    const r = await sendGiftEmail(db, crypto, g.id);
    await recordAudit(db, { action: "gift.send", outcome: r.ok ? "success" : "failure", actorUserId: null, businessId: b.id, resourceType: "gift", resourceId: g.id, ip: req.ip, metadata: { by: "buyer" } });
    if (!r.ok) throw new HttpError(r.busy ? 409 : 503, "email_failed", r.busy ? "It's being emailed right now." : `It couldn't be emailed just now. Please try again later, or contact ${b.name}.`);
    return { ok: true };
  });
}

type Settled = { status: "paid"; deliveredTo: string; deliverOn: string } | { status: "action"; orderId: string; clientSecret: string } | { status: "failed"; message: string };

/** Turning a Stripe payment into a sale and a certificate (from the page, or from the background check). */
function giftOrderBook(db: Db, crypto: FieldCrypto) {

  async function paidView(orderId: string) {
    const o = (await db.query("SELECT details_enc FROM online_gift_orders WHERE id = $1", [orderId])).rows[0];
    const d = JSON.parse(crypto.decrypt(o.details_enc)) as OrderDetails;
    return { deliveredTo: d.deliver === "me" ? "you" : d.recipientName, deliverOn: d.deliverOn };
  }

  async function settle(businessId: string, orderId: string, intent: StripeIntent): Promise<Settled> {
    if (intent.status === "requires_action" && intent.client_secret) return { status: "action", orderId, clientSecret: intent.client_secret };
    if (intent.status === "processing") return { status: "action", orderId, clientSecret: intent.client_secret ?? "" };
    if (intent.status !== "succeeded") {
      await db.query("UPDATE online_gift_orders SET status = 'failed' WHERE id = $1 AND status = 'pending'", [orderId]);
      return { status: "failed", message: intent.last_payment_error?.message ?? "The payment didn't go through. Your card wasn't charged." };
    }
    const giftId = await finish(businessId, orderId, intent);
    if (giftId) await deliver(businessId, orderId, giftId);
    return { status: "paid", ...(await paidView(orderId)) };
  }

  /** Records the sale and makes the certificate, exactly once. Returns the new certificate's id (null if already done). */
  async function finish(businessId: string, orderId: string, intent: StripeIntent): Promise<string | null> {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const o = (await c.query("SELECT * FROM online_gift_orders WHERE id = $1 AND business_id = $2 FOR UPDATE", [orderId, businessId])).rows[0];
      if (!o || o.status === "paid") {
        await c.query("ROLLBACK");
        return null;
      }
      if (intent.id !== o.payment_intent_id || intent.amount !== o.amount_cents + o.fee_cents) throw new Error("payment does not match the order");
      const d = JSON.parse(crypto.decrypt(o.details_enc)) as OrderDetails;
      const b = (await c.query("SELECT timezone, state, gift_expire_years FROM businesses WHERE id = $1", [businessId])).rows[0];
      // Online sales have no cashier: they are recorded under the owner.
      const owner = (await c.query("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [businessId])).rows[0].user_id as string;
      const saleDate = utcToZoned(Date.now(), b.timezone).date;
      // The subtotal is the certificate; the surcharge is its own line on top (as at checkout).
      const total = o.amount_cents + o.fee_cents;
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${businessId}`]);
      const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [businessId])).rows[0]!.n;
      const saleId = (
        await c.query<{ id: string }>(
          `INSERT INTO sales (business_id, receipt_number, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by, client_id)
           VALUES ($1,$2,$3,$4,0,0,0,0,0,$5,0,$6,$7) RETURNING id`,
          [businessId, receipt, saleDate, o.amount_cents, total, owner, o.client_id],
        )
      ).rows[0]!.id;
      await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,0,'gift',$3,$2,1,false)", [saleId, o.amount_cents, crypto.encrypt("Gift certificate (online)")]);
      if (o.fee_cents) await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,1,'surcharge',$3,$2,1,false)", [saleId, o.fee_cents, crypto.encrypt(feeName(o.fee_bps))]);
      await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents, reference_enc) VALUES ($1,'card_online',$2,$3)", [saleId, total, crypto.encrypt(intent.id)]);
      let code = "";
      for (let attempt = 0; attempt < 5; attempt++) {
        code = newGiftCode((n) => randomBytes(n));
        if (!(await c.query("SELECT 1 FROM gift_certificates WHERE code_lookup = ANY($1)", [crypto.lookups(code)])).rowCount) break;
      }
      // A chosen day: emailed at 8 AM the business's time.
      const deliverAt = d.deliverOn ? new Date(zonedToUtc(+d.deliverOn.slice(0, 4), +d.deliverOn.slice(5, 7), +d.deliverOn.slice(8, 10), 8, 0, 0, b.timezone)).toISOString() : new Date().toISOString();
      const giftId = (
        await c.query<{ id: string }>(
          `INSERT INTO gift_certificates (business_id, code_lookup, code_enc, initial_cents, sale_id, recipient_name_enc, recipient_email_enc, from_name_enc, message_enc,
             design, deliver_method, deliver_at, created_by, created_date, good_for_enc, headline_enc, expires_on)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'email',$11,$12,$13,$14,$15,$16) RETURNING id`,
          [businessId, crypto.lookup(code), crypto.encrypt(code), o.amount_cents, saleId, crypto.encrypt(d.recipientName), crypto.encrypt(d.recipientEmail),
            crypto.encrypt(d.fromName), d.message ? crypto.encrypt(d.message) : null, d.design, deliverAt, owner, saleDate, d.goodFor ? crypto.encrypt(d.goodFor) : null, crypto.encrypt(giftDesignInfo(d.design).headline),
            giftExpiresOn(saleDate, giftExpireYears(b.state, b.gift_expire_years))],
        )
      ).rows[0]!.id;
      await c.query("UPDATE online_gift_orders SET status = 'paid', paid_at = now(), sale_id = $2, gift_id = $3 WHERE id = $1", [orderId, saleId, giftId]);
      await syncSale(c, crypto, businessId, saleId, null);
      await c.query("COMMIT");
      await recordAudit(db, { action: "online_gift.pay", outcome: "success", actorUserId: null, businessId, resourceType: "gift", resourceId: giftId, metadata: { amountCents: o.amount_cents, feeCents: o.fee_cents } });
      return giftId;
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  /** Emails the certificate now (unless a later day was chosen) and the buyer a receipt. */
  async function deliver(businessId: string, orderId: string, giftId: string) {
    const o = (await db.query("SELECT amount_cents, fee_cents, fee_bps, details_enc FROM online_gift_orders WHERE id = $1", [orderId])).rows[0];
    const d = JSON.parse(crypto.decrypt(o.details_enc)) as OrderDetails;
    if (!d.deliverOn) await sendGiftEmail(db, crypto, giftId, { onlyIfNotDelivered: true }); // a failure is retried by the regular gift email job
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) return;
    const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
    const business = b.display_name || b.name;
    const when = d.deliverOn ? `It will be emailed to ${d.recipientName} on ${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${d.deliverOn}T00:00:00Z`))}.` : d.deliver === "me" ? "It was emailed to you in a separate email, to print or forward." : `It was emailed to ${d.recipientName}.`;
    const lines = [
      `Thank you for your purchase from ${business}.`,
      `Gift certificate for ${d.recipientName}: ${formatCents(o.amount_cents)}`,
      ...(o.fee_cents ? [`${feeName(o.fee_bps)}: ${formatCents(o.fee_cents)}`] : []),
      `Total paid: ${formatCents(o.amount_cents + o.fee_cents)}`,
      when,
    ];
    try {
      await sendClientMail(mail, d.buyerEmail, `Your gift certificate receipt from ${business}`, lines.join("\n\n"), lines.map((l) => `<p>${esc(l)}</p>`).join(""));
    } catch {
      // The certificate itself is what matters; the receipt is a courtesy.
    }
  }
  return { settle, paidView };
}

/**
 * A buyer who closes the page during the bank's check (3-D Secure) may still pay. Every few minutes,
 * orders still waiting are checked with Stripe: paid ones become certificates; after a day, the rest are closed.
 */
export async function checkWaitingGiftOrders(db: Db, crypto: FieldCrypto, stripe: StripeApi): Promise<{ paid: number; failed: number }> {
  const book = giftOrderBook(db, crypto);
  const waiting = (
    await db.query(
      `SELECT o.id, o.business_id, o.payment_intent_id, o.created_at < now() - interval '1 day' AS old, b.stripe_secret_enc
         FROM online_gift_orders o JOIN businesses b ON b.id = o.business_id
        WHERE o.status = 'pending' AND o.payment_intent_id IS NOT NULL AND o.created_at > now() - interval '7 days' AND o.created_at < now() - interval '2 minutes'
          AND b.stripe_secret_enc IS NOT NULL ORDER BY o.created_at LIMIT 50`,
    )
  ).rows;
  let paid = 0;
  let failed = 0;
  for (const o of waiting) {
    try {
      const intent = await stripe.intent(crypto.decrypt(o.stripe_secret_enc), o.payment_intent_id);
      if (intent.status === "succeeded") {
        if ((await book.settle(o.business_id, o.id, intent)).status === "paid") paid++;
      } else if (["canceled", "requires_payment_method"].includes(intent.status) || o.old) {
        await db.query("UPDATE online_gift_orders SET status = 'failed' WHERE id = $1 AND status = 'pending'", [o.id]);
        failed++;
      }
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  return { paid, failed };
}

/** Why an online order can't be refunded in one step, or null when it can. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function onlineOrderProblem(q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, o: { status: string; payment_intent_id: string | null; sale_id: string | null; gift_id: string | null; refunded_at: Date | null }): Promise<string | null> {
  if (o.refunded_at) return "This order was already refunded.";
  if (o.status !== "paid" || !o.payment_intent_id || !o.sale_id || !o.gift_id) return "This order isn't paid.";
  const g = (
    await q.query("SELECT voided_at, void_refund_cents, COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = $1), 0)::int AS used FROM gift_certificates WHERE id = $1", [o.gift_id])
  ).rows[0];
  // Voided with nothing given back: the order can still be refunded through Stripe.
  if (g.voided_at && g.void_refund_cents > 0) return "The gift certificate was voided and money was given back for it. If that money never left, an owner can undo it on the certificate's page.";
  if (g.used > 0) return "Part of the gift certificate was already used, so the whole order can't be refunded. Refund what's fair by hand.";
  const done = (await q.query("SELECT COUNT(*)::int AS n FROM sale_refunds WHERE sale_id = $1", [o.sale_id])).rows[0].n;
  if (done > 0) return "Part of this sale was already refunded by hand.";
  return null;
}
