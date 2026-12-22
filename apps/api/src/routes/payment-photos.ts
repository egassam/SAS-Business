import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { canSeeClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { detectReceipt } from "./accounting-extras.js";

const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_PAYMENT_PHOTOS = 5;
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

export interface PaymentPhoto { id: string; mime: string }

/** The pictures on each of an invoice's payments, by payment id. */
export async function invoicePaymentPhotos(db: Pick<Db, "query">, invoiceId: string): Promise<Map<string, PaymentPhoto[]>> {
  const rows = (
    await db.query<{ id: string; mime: string; payment_id: string }>(
      `SELECT f.id, f.mime, f.invoice_payment_id AS payment_id FROM payment_photos f JOIN invoice_payments p ON p.id = f.invoice_payment_id
        WHERE p.invoice_id = $1 AND f.deleted_at IS NULL ORDER BY f.created_at`,
      [invoiceId],
    )
  ).rows;
  const out = new Map<string, PaymentPhoto[]>();
  for (const r of rows) out.set(r.payment_id, [...(out.get(r.payment_id) ?? []), { id: r.id, mime: r.mime }]);
  return out;
}

export async function salePhotos(db: Pick<Db, "query">, saleId: string): Promise<PaymentPhoto[]> {
  return (await db.query<PaymentPhoto>("SELECT id, mime FROM payment_photos WHERE sale_id = $1 AND deleted_at IS NULL ORDER BY created_at", [saleId])).rows;
}

const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

/**
 * Pictures of payments received, on an invoice payment or a sale (owner, 2026-12-22): optional, seen
 * by the people who can open that invoice or sale and see its client, and never by the client.
 */
export async function registerPaymentPhotos(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  type Need = "read" | "write";
  interface Target { businessId: string; userId: string; column: "invoice_payment_id" | "sale_id"; id: string; closed: boolean }

  async function invoicePayment(req: FastifyRequest, businessId: string, invoiceId: string, paymentId: string, need: Need): Promise<Target> {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!can(m.role, need === "write" ? "finance:write" : "finance:read")) throw new HttpError(403, "forbidden", "Your role can't use invoices.");
    const p = (
      await db.query<{ id: string; client_id: string; removed_at: Date | null }>(
        "SELECT p.id, i.client_id, p.removed_at FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = $1 AND i.id = $2 AND i.business_id = $3",
        [uuidParam(paymentId), uuidParam(invoiceId), m.businessId],
      )
    ).rows[0];
    if (!p || !(await canSeeClient(db, m.businessId, m.userId, p.client_id))) throw new HttpError(404, "not_found");
    return { businessId: m.businessId, userId: m.userId, column: "invoice_payment_id", id: p.id, closed: Boolean(p.removed_at) };
  }

  async function sale(req: FastifyRequest, businessId: string, saleId: string, need: Need): Promise<Target> {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!(can(m.role, "sales:write") || (need === "read" && can(m.role, "finance:read")))) throw new HttpError(403, "forbidden");
    const s = (await db.query<{ id: string; client_id: string | null }>("SELECT id, client_id FROM sales WHERE id = $1 AND business_id = $2", [uuidParam(saleId), m.businessId])).rows[0];
    if (!s || (s.client_id && !(await canSeeClient(db, m.businessId, m.userId, s.client_id)))) throw new HttpError(404, "not_found");
    return { businessId: m.businessId, userId: m.userId, column: "sale_id", id: s.id, closed: false };
  }

  async function add(req: FastifyRequest, t: Target): Promise<PaymentPhoto> {
    if (t.closed) throw new HttpError(409, "payment_removed", "This payment was removed, so pictures can't be added to it.");
    const { dataBase64 } = z.object({ dataBase64: z.string().min(16).max(11_500_000) }).parse(req.body);
    const bytes = Buffer.from(dataBase64, "base64");
    if (bytes.length > MAX_BYTES) throw new HttpError(400, "invalid_file", "The picture is too big. Use one under 8 MB.");
    const mime = detectReceipt(bytes);
    if (!mime || mime === "application/pdf") throw new HttpError(400, "invalid_file", "Use a picture (JPG, PNG, WebP or HEIC).");
    const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM payment_photos WHERE ${t.column} = $1 AND deleted_at IS NULL`, [t.id])).rows[0]!.n;
    if (count >= MAX_PAYMENT_PHOTOS) throw new HttpError(400, "too_many", `A payment can have up to ${MAX_PAYMENT_PHOTOS} pictures.`);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO payment_photos (business_id, ${t.column}, mime, size_bytes, file_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [t.businessId, t.id, mime, bytes.length, crypto.sealFile(bytes), t.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "payment.photo_add", outcome: "success", actorUserId: t.userId, businessId: t.businessId, resourceType: "payment_photo", resourceId: id, ip: req.ip, metadata: { [t.column === "sale_id" ? "saleId" : "paymentId"]: t.id, bytes: bytes.length } });
    return { id, mime };
  }

  async function open(req: FastifyRequest, t: Target, photoId: string) {
    const f = (
      await db.query<{ id: string; mime: string; file_enc: Buffer }>(`SELECT id, mime, file_enc FROM payment_photos WHERE id = $1 AND ${t.column} = $2 AND business_id = $3 AND deleted_at IS NULL`, [uuidParam(photoId), t.id, t.businessId])
    ).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "payment.photo_view", outcome: "success", actorUserId: t.userId, businessId: t.businessId, resourceType: "payment_photo", resourceId: f.id, ip: req.ip });
    return f;
  }

  async function remove(req: FastifyRequest, t: Target, photoId: string) {
    const id = uuidParam(photoId);
    const r = await db.query(`UPDATE payment_photos SET deleted_at = now() WHERE id = $1 AND ${t.column} = $2 AND business_id = $3 AND deleted_at IS NULL`, [id, t.id, t.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "payment.photo_remove", outcome: "success", actorUserId: t.userId, businessId: t.businessId, resourceType: "payment_photo", resourceId: id, ip: req.ip });
    return { ok: true };
  }

  type InvoiceParams = { id: string; invoiceId: string; paymentId: string; photoId: string };
  type SaleParams = { id: string; saleId: string; photoId: string };
  const places = [
    { url: "/api/businesses/:id/invoices/:invoiceId/payments/:paymentId/photos", find: (req: FastifyRequest, need: Need) => { const p = req.params as InvoiceParams; return invoicePayment(req, p.id, p.invoiceId, p.paymentId, need); } },
    { url: "/api/businesses/:id/sales/:saleId/photos", find: (req: FastifyRequest, need: Need) => { const p = req.params as SaleParams; return sale(req, p.id, p.saleId, need); } },
  ];
  for (const { url, find } of places) {
    app.post(url, { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => reply.status(201).send(await add(req, await find(req, "write"))));
    app.get(`${url}/:photoId`, async (req, reply) => {
      const f = await open(req, await find(req, "read"), (req.params as { photoId: string }).photoId);
      return reply
        .header("Content-Type", f.mime)
        .header("Content-Disposition", `inline; filename="payment.${EXTENSION[f.mime]}"`)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .send(crypto.openFile(f.file_enc));
    });
    app.delete(`${url}/:photoId`, async (req) => remove(req, await find(req, "write"), (req.params as { photoId: string }).photoId));
  }
}
