import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { MONEY_METHODS, can, formatCents, giftChoiceWarning, giftExpireYears, giftExpired, giftLaw, giftLongDate, giftCodeForLookup, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { giftPdf, giftPdfName } from "../gift-pdf.js";
import { giftCardData, sendGiftEmail } from "../gifts.js";
import { syncGift } from "../ledger.js";
import { inTransaction } from "./scheduling.js";

/** The business's own date today (YYYY-MM-DD), in SQL, for a query that joins businesses as `b`. */
export const BUSINESS_TODAY_SQL = "to_char(now() AT TIME ZONE b.timezone, 'YYYY-MM-DD')";

/** What is still owed on every valid gift certificate right now (the liability): not void, not expired. */
export async function outstandingGiftsCents(db: Db, businessId: string): Promise<number> {
  const r = await db.query<{ t: string }>(
    `SELECT COALESCE(SUM(g.initial_cents - COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id), 0)), 0) AS t
       FROM gift_certificates g JOIN businesses b ON b.id = g.business_id
      WHERE g.business_id = $1 AND g.voided_at IS NULL AND (g.expires_on IS NULL OR g.expires_on >= ${BUSINESS_TODAY_SQL})`,
    [businessId],
  );
  return Number(r.rows[0]!.t);
}

export async function registerGifts(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function member(req: FastifyRequest, businessId: string, need: "sell" | "report") {
    const m = await requireMembership(db, req, businessId, null);
    const ok = need === "sell" ? can(m.role, "sales:write") : can(m.role, "sales:write") || can(m.role, "finance:read");
    if (!ok) throw new HttpError(403, "forbidden");
    return m;
  }

  async function load(businessId: string, id: string) {
    const giftId = z.uuid().safeParse(id);
    if (!giftId.success) throw new HttpError(404, "not_found");
    const g = (
      await db.query(
        `SELECT g.*, COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id), 0)::int AS used,
                s.receipt_number, s.total_cents AS sale_total, (SELECT ${BUSINESS_TODAY_SQL} FROM businesses b WHERE b.id = g.business_id) AS today,
                (SELECT COALESCE(SUM(f.amount_cents), 0) FROM sale_refunds f WHERE f.sale_id = g.sale_id)::int AS sale_refunded,
                (SELECT o.refunded_at IS NULL FROM online_gift_orders o WHERE o.gift_id = g.id) AS online_unrefunded
           FROM gift_certificates g LEFT JOIN sales s ON s.id = g.sale_id WHERE g.id = $1 AND g.business_id = $2`,
        [giftId.data, businessId],
      )
    ).rows[0];
    if (!g) throw new HttpError(404, "not_found");
    return g;
  }

  const isExpired = (g: Record<string, unknown>) => giftExpired(g.expires_on as string | null, g.today as string);
  const view = (g: Record<string, unknown> & { used: number }, showCode: boolean) => ({
    id: g.id as string,
    code: showCode ? crypto.decrypt(g.code_enc as string) : `…${crypto.decrypt(g.code_enc as string).slice(-4)}`,
    initialCents: g.initial_cents as number,
    balanceCents: g.voided_at || isExpired(g) ? 0 : (g.initial_cents as number) - g.used,
    /** What was left on it the day it expired (kept by the business), or 0. */
    expiredCents: !g.voided_at && isExpired(g) ? (g.initial_cents as number) - g.used : 0,
    /** Its last day (YYYY-MM-DD), or null when it never expires. */
    expiresOn: (g.expires_on as string | null) ?? null,
    expired: isExpired(g),
    recipientName: crypto.decrypt(g.recipient_name_enc as string),
    recipientEmail: g.recipient_email_enc ? crypto.decrypt(g.recipient_email_enc as string) : "",
    fromName: crypto.decrypt(g.from_name_enc as string),
    message: g.message_enc ? crypto.decrypt(g.message_enc as string) : "",
    headline: showCode && g.headline_enc ? crypto.decrypt(g.headline_enc as string) : "",
    goodFor: showCode && g.good_for_enc ? crypto.decrypt(g.good_for_enc as string) : "",
    design: g.design as string,
    deliverMethod: g.deliver_method as string,
    deliverAt: g.deliver_at as string | null,
    deliveredAt: g.delivered_at as string | null,
    createdDate: g.created_date as string,
    voided: g.voided_at !== null,
    receiptNumber: (g.receipt_number as number | null) ?? null,
    saleId: (g.sale_id as string | null) ?? null,
    /** What the void said was given back (0 when nothing, or when the money went back through its sale). */
    voidRefundCents: (g.void_refund_cents as number) ?? 0,
    voidMethod: (g.void_method as string | null) ?? null,
    /** Money for it already went back on its receipt, so voiding it gives nothing back again. */
    saleRefunded: ((g.sale_refunded as number | undefined) ?? 0) > 0,
    /** Bought online and not refunded: the money goes back through Stripe with Refund this order. */
    boughtOnline: g.online_unrefunded === true,
  });

  /** Balance check by code (the code itself is never stored in plain text). */
  app.get<{ Params: { id: string }; Querystring: { code?: string } }>("/api/businesses/:id/gift-certificates/lookup", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id, "sell");
    const code = giftCodeForLookup(req.query.code ?? "");
    if (!code) throw new HttpError(400, "invalid_input", "Check the code: it looks like GFT-XXXX-XXXX-XXXX.");
    const row = (await db.query("SELECT id FROM gift_certificates WHERE code_lookup = ANY($1) AND business_id = $2", [crypto.lookups(code), m.businessId])).rows[0];
    if (!row) {
      await recordAudit(db, { action: "gift.lookup", outcome: "denied", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
      throw new HttpError(404, "gift_not_found", "No gift certificate has that code.");
    }
    const g = await load(m.businessId, row.id);
    await recordAudit(db, { action: "gift.lookup", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip });
    const expired = isExpired(g);
    return {
      id: g.id, code, balanceCents: g.voided_at || expired ? 0 : g.initial_cents - g.used, voided: g.voided_at !== null,
      expiresOn: g.expires_on ?? null, expired, recipientName: crypto.decrypt(g.recipient_name_enc),
    };
  });

  /** Every certificate and the total outstanding. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/gift-certificates", async (req) => {
    const m = await member(req, req.params.id, "report");
    const rows = (
      await db.query(
        `SELECT g.*, COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id), 0)::int AS used, s.receipt_number, ${BUSINESS_TODAY_SQL} AS today
           FROM gift_certificates g JOIN businesses b ON b.id = g.business_id LEFT JOIN sales s ON s.id = g.sale_id WHERE g.business_id = $1 ORDER BY g.created_at DESC`,
        [m.businessId],
      )
    ).rows;
    await recordAudit(db, { action: "gift.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { outstandingCents: await outstandingGiftsCents(db, m.businessId), giftCertificates: rows.map((g) => view(g, false)) };
  });

  /**
   * Expiration for certificates sold now: the owner's choice (null follows the state's rule, 0 never, else years),
   * what it comes to, and the state's rule as the suggestion.
   */
  async function expiry(businessId: string) {
    const r = (await db.query<{ state: string | null; y: number | null; today: string }>(
      `SELECT state, gift_expire_years AS y, ${BUSINESS_TODAY_SQL} AS today FROM businesses b WHERE id = $1`,
      [businessId],
    )).rows[0]!;
    const law = giftLaw(r.state);
    return {
      state: r.state, choice: r.y, expireYears: giftExpireYears(r.state, r.y), stateYears: law.years, law: law.law,
      warning: giftChoiceWarning(r.state, r.y), today: r.today,
    };
  }
  app.get<{ Params: { id: string } }>("/api/businesses/:id/gift-expiry", async (req) => {
    const m = await member(req, req.params.id, "report");
    return expiry(m.businessId);
  });

  /** The owner picks how long certificates sold from now on last (owners and admins); already sold ones keep their dates. */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/gift-expiry", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { choice } = z
      .object({ choice: z.union([z.null(), z.literal(0), z.number().int().min(5, "Federal law requires at least 5 years.").max(25)]) })
      .parse(req.body);
    await db.query("UPDATE businesses SET gift_expire_years = $2 WHERE id = $1", [m.businessId, choice]);
    await recordAudit(db, { action: "gift.expiry_setting", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { choice } });
    return expiry(m.businessId);
  });

  /** One certificate with its full code, for printing. */
  app.get<{ Params: { id: string; giftId: string } }>("/api/businesses/:id/gift-certificates/:giftId", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const g = await load(m.businessId, req.params.giftId);
    await recordAudit(db, { action: "gift.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip });
    return view(g, true);
  });

  /** The designed certificate as a PDF, to print or send yourself. */
  app.get<{ Params: { id: string; giftId: string } }>("/api/businesses/:id/gift-certificates/:giftId/pdf", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const g = await load(m.businessId, req.params.giftId);
    const card = await giftCardData(db, crypto, g);
    const pdf = await giftPdf(card);
    await recordAudit(db, { action: "gift.pdf", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip });
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${giftPdfName(card.code)}"`)
      .header("cache-control", "no-store")
      .send(pdf);
  });

  /** Emails (or re-emails) a certificate now, optionally to a new address. */
  app.post<{ Params: { id: string; giftId: string } }>("/api/businesses/:id/gift-certificates/:giftId/send", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const g = await load(m.businessId, req.params.giftId);
    const { email } = z.object({ email: z.email().max(254).optional() }).parse(req.body ?? {});
    if (email) await db.query("UPDATE gift_certificates SET recipient_email_enc = $2, deliver_method = 'email' WHERE id = $1", [g.id, crypto.encrypt(email)]);
    const r = await sendGiftEmail(db, crypto, g.id);
    await recordAudit(db, { action: "gift.send", outcome: r.ok ? "success" : "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip });
    if (!r.ok) throw new HttpError(400, "email_failed", r.error ?? "The email could not be sent.");
    return { ok: true };
  });

  /** Voids a certificate, paying back some or all of what is left (anything kept counts as earned). */
  app.post<{ Params: { id: string; giftId: string } }>("/api/businesses/:id/gift-certificates/:giftId/void", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const b = z.object({ method: z.enum(MONEY_METHODS), amountCents: z.number().int().min(0) }).parse(req.body);
    const g = await load(m.businessId, req.params.giftId);
    if (g.voided_at) throw new HttpError(409, "gift_void", "This gift certificate is already void.");
    if (isExpired(g)) throw new HttpError(409, "gift_expired", `This gift certificate expired on ${giftLongDate(g.expires_on)}, so it can't be voided.`);
    const left = g.initial_cents - g.used;
    if (b.amountCents > left) throw new HttpError(400, "invalid_input", `At most ${formatCents(left)} is left on it.`);
    // Money is given back once: on the receipt, or here, never both.
    if (b.amountCents > 0 && g.sale_refunded > 0) {
      throw new HttpError(400, "already_refunded", `Receipt #${g.receipt_number} was already refunded, so no money goes back again. Void it with $0.00.`);
    }
    if (b.amountCents > 0 && g.online_unrefunded) {
      throw new HttpError(400, "bought_online", `This certificate was bought online by card. Use Refund this order on receipt #${g.receipt_number}, which sends the money back through Stripe.`);
    }
    const tz = (await db.query("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0].timezone;
    // Its sale was refunded in full: that refund was the money back, so none of it counts as earned.
    const bySale = g.sale_id !== null && g.sale_refunded >= g.sale_total;
    await inTransaction(db, async (c) => {
      await c.query("UPDATE gift_certificates SET voided_at = now(), voided_date = $2, void_refund_cents = $3, void_method = $4, voided_by_order_refund = $5 WHERE id = $1", [
        g.id, utcToZoned(Date.now(), tz).date, b.amountCents, b.amountCents > 0 ? b.method : null, bySale,
      ]);
      await syncGift(c, crypto, m.businessId, g.id, m.userId);
    });
    await recordAudit(db, { action: "gift.void", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip, metadata: { refundCents: b.amountCents } });
    return { ok: true };
  });

  /**
   * Undoes the money part of a void (owners and admins), for money that was recorded but never left,
   * such as a refund recorded twice. The certificate stays void.
   */
  app.post<{ Params: { id: string; giftId: string } }>("/api/businesses/:id/gift-certificates/:giftId/undo-void-refund", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const g = await load(m.businessId, req.params.giftId);
    if (!g.voided_at || g.void_refund_cents <= 0) throw new HttpError(400, "invalid_input", "No money was given back when this certificate was voided.");
    const bySale = g.sale_id !== null && g.sale_refunded >= g.sale_total;
    await inTransaction(db, async (c) => {
      await c.query(
        "UPDATE gift_certificates SET void_refund_undone_cents = void_refund_cents, void_refund_cents = 0, void_method = NULL, voided_by_order_refund = $2 WHERE id = $1",
        [g.id, bySale],
      );
      await syncGift(c, crypto, m.businessId, g.id, m.userId);
    });
    await recordAudit(db, { action: "gift.void_refund_undo", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip, metadata: { refundCents: g.void_refund_cents } });
    return { ok: true };
  });
}
