import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { MONEY_METHODS, can, formatCents, normalizeGiftCode, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { giftPdf, giftPdfName } from "../gift-pdf.js";
import { giftCardData, sendGiftEmail } from "../gifts.js";

/** What is still owed on every valid gift certificate right now (the liability). */
export async function outstandingGiftsCents(db: Db, businessId: string): Promise<number> {
  const r = await db.query<{ t: string }>(
    `SELECT COALESCE(SUM(g.initial_cents - COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id), 0)), 0) AS t
       FROM gift_certificates g WHERE g.business_id = $1 AND g.voided_at IS NULL`,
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
                s.receipt_number
           FROM gift_certificates g LEFT JOIN sales s ON s.id = g.sale_id WHERE g.id = $1 AND g.business_id = $2`,
        [giftId.data, businessId],
      )
    ).rows[0];
    if (!g) throw new HttpError(404, "not_found");
    return g;
  }

  const view = (g: Record<string, unknown> & { used: number }, showCode: boolean) => ({
    id: g.id as string,
    code: showCode ? crypto.decrypt(g.code_enc as string) : `…${crypto.decrypt(g.code_enc as string).slice(-4)}`,
    initialCents: g.initial_cents as number,
    balanceCents: g.voided_at ? 0 : (g.initial_cents as number) - g.used,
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
  });

  /** Balance check by code (the code itself is never stored in plain text). */
  app.get<{ Params: { id: string }; Querystring: { code?: string } }>("/api/businesses/:id/gift-certificates/lookup", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id, "sell");
    const code = normalizeGiftCode(req.query.code ?? "");
    if (!code) throw new HttpError(400, "invalid_input", "Check the code: it looks like GFT-XXXX-XXXX-XXXX.");
    const row = (await db.query("SELECT id FROM gift_certificates WHERE code_lookup = ANY($1) AND business_id = $2", [crypto.lookups(code), m.businessId])).rows[0];
    if (!row) {
      await recordAudit(db, { action: "gift.lookup", outcome: "denied", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
      throw new HttpError(404, "gift_not_found", "No gift certificate has that code.");
    }
    const g = await load(m.businessId, row.id);
    await recordAudit(db, { action: "gift.lookup", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip });
    return { id: g.id, code, balanceCents: g.voided_at ? 0 : g.initial_cents - g.used, voided: g.voided_at !== null, recipientName: crypto.decrypt(g.recipient_name_enc) };
  });

  /** Every certificate and the total outstanding. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/gift-certificates", async (req) => {
    const m = await member(req, req.params.id, "report");
    const rows = (
      await db.query(
        `SELECT g.*, COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id), 0)::int AS used, s.receipt_number
           FROM gift_certificates g LEFT JOIN sales s ON s.id = g.sale_id WHERE g.business_id = $1 ORDER BY g.created_at DESC`,
        [m.businessId],
      )
    ).rows;
    await recordAudit(db, { action: "gift.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { outstandingCents: await outstandingGiftsCents(db, m.businessId), giftCertificates: rows.map((g) => view(g, false)) };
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
    const left = g.initial_cents - g.used;
    if (b.amountCents > left) throw new HttpError(400, "invalid_input", `At most ${formatCents(left)} is left on it.`);
    const tz = (await db.query("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0].timezone;
    await db.query("UPDATE gift_certificates SET voided_at = now(), voided_date = $2, void_refund_cents = $3, void_method = $4 WHERE id = $1", [
      g.id, utcToZoned(Date.now(), tz).date, b.amountCents, b.method,
    ]);
    await recordAudit(db, { action: "gift.void", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", resourceId: g.id, ip: req.ip, metadata: { refundCents: b.amountCents } });
    return { ok: true };
  });
}
