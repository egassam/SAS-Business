import type { FastifyInstance, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { DESIGN_FIELD_LIMITS, DESIGN_FONT_IDS, DESIGN_FORMAT_IDS, DESIGN_KIND_IDS, DESIGN_LAYOUT_IDS, DESIGN_THEME_IDS, designFieldsProblem, photoRef, type DesignFields } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { jpegSize } from "../social.js";

const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const text = (max: number) => z.string().trim().max(max).default("");
const designBody = z.object({
  kind: z.enum(DESIGN_KIND_IDS as [string, ...string[]], { message: "Choose what the design is for." }),
  format: z.enum(DESIGN_FORMAT_IDS as [string, ...string[]], { message: "Choose a size." }),
  theme: z.enum(DESIGN_THEME_IDS as [string, ...string[]], { message: "Choose a color style." }),
  fields: z.object({
    headline: text(DESIGN_FIELD_LIMITS.headline),
    body: text(DESIGN_FIELD_LIMITS.body),
    badge: text(DESIGN_FIELD_LIMITS.badge),
    cta: text(DESIGN_FIELD_LIMITS.cta),
    contact: text(DESIGN_FIELD_LIMITS.contact),
    person: text(DESIGN_FIELD_LIMITS.person),
    title: text(DESIGN_FIELD_LIMITS.title),
    qr: z.boolean().default(false),
    qrUrl: text(DESIGN_FIELD_LIMITS.qrUrl),
    address: z.boolean().default(false),
    layout: z.enum(DESIGN_LAYOUT_IDS as [string, ...string[]], { message: "Choose a layout." }).default("classic"),
    font: z.enum(DESIGN_FONT_IDS as [string, ...string[]], { message: "Choose a font style." }).default("classic"),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Choose a color.").optional(),
    photo: z.string().max(80).nullable().default(null),
    photoY: z.enum(["top", "center", "bottom"]).default("center"),
  }),
});

/** Your own photos: up to this many per business, each a JPEG made smaller in the browser first. */
export const PHOTO_LIMIT = 200;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const THUMB_MAX_BYTES = 300 * 1024;
const photoBody = z.object({ image: z.string().max(7_200_000), thumb: z.string().max(420_000) });
const jpegFrom = (dataUrl: string, max: number) => {
  const mt = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  const bytes = mt ? Buffer.from(mt[1]!, "base64") : null;
  const size = bytes ? jpegSize(bytes) : null;
  if (!bytes || !size) throw new HttpError(400, "invalid_input", "That photo couldn't be read. Try a JPG or PNG photo.");
  if (bytes.length > max) throw new HttpError(400, "invalid_input", "That photo is too large. Try a smaller one.");
  return { bytes, ...size };
};

/**
 * Marketing: the design studio. Designs hold business marketing wording only; the
 * wording is encrypted anyway. Needs marketing:write (owner, admin, manager).
 */
export async function registerMarketing(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const member = (req: FastifyRequest, businessId: string) => requireMembership(db, req, businessId, "marketing:write");
  const parse = async (body: unknown, businessId: string) => {
    const b = designBody.parse(body);
    const problem = designFieldsProblem(b.fields as DesignFields);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    // One of your own photos must be this business's.
    const ref = photoRef(b.fields.photo);
    if (ref?.kind === "mine" && !(await db.query("SELECT 1 FROM business_photos WHERE id = $1 AND business_id = $2", [ref.id, businessId])).rowCount) {
      throw new HttpError(400, "invalid_input", "That photo isn't in your photos any more. Choose another.");
    }
    return b;
  };
  const row = (r: { id: string; kind: string; format: string; theme: string; fields_enc: string; updated_at: Date }) => ({
    id: r.id, kind: r.kind, format: r.format, theme: r.theme, fields: JSON.parse(crypto.decrypt(r.fields_enc)) as DesignFields, updatedAt: r.updated_at,
  });

  /** What designs start from: the business's name, type, phone, logo, color and booking page. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/marketing/profile", async (req) => {
    const m = await member(req, req.params.id);
    const b = (
      await db.query(
        "SELECT name, display_name, template_id, contact_phone, brand_color, logo_mime, logo_version, booking_enabled, booking_slug, (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AND EXISTS (SELECT 1 FROM membership_plans mp WHERE mp.business_id = businesses.id AND mp.active AND mp.online)) AS join_online FROM businesses WHERE id = $1",
        [m.businessId],
      )
    ).rows[0]!;
    return {
      name: b.display_name || b.name,
      templateId: b.template_id,
      phone: b.contact_phone ?? "",
      brandColor: b.brand_color,
      logoUrl: b.logo_mime ? `/api/businesses/${m.businessId}/logo?v=${b.logo_version}` : null,
      bookingPath: b.booking_enabled && b.booking_slug ? `/book/${b.booking_slug}` : null,
      /** The membership Join page, when plans are offered online (for a "Join" QR code). */
      joinPath: b.join_online && b.booking_slug ? `/join/${b.booking_slug}` : null,
    };
  });

  /** A QR code (SVG) for a web address on a design. */
  app.get<{ Params: { id: string }; Querystring: { url?: string } }>("/api/businesses/:id/marketing/qr", async (req) => {
    await member(req, req.params.id);
    const url = z.string().trim().max(300).regex(/^https?:\/\/[^\s<>"]+$/i, "Enter a web address starting with https://.").parse(req.query.url ?? "");
    // The squares of the code, row by row ("1" is dark), for the design studio to draw.
    const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
    const size = qr.modules.size;
    const rows = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => (qr.modules.get(x, y) ? "1" : "0")).join(""));
    return { svg: await QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M" }), rows };
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/designs", async (req) => {
    const m = await member(req, req.params.id);
    const rows = (await db.query("SELECT * FROM marketing_designs WHERE business_id = $1 ORDER BY updated_at DESC LIMIT 200", [m.businessId])).rows;
    return { designs: rows.map(row) };
  });

  app.get<{ Params: { id: string; designId: string } }>("/api/businesses/:id/designs/:designId", async (req) => {
    const m = await member(req, req.params.id);
    const r = (await db.query("SELECT * FROM marketing_designs WHERE id = $1 AND business_id = $2", [uuidParam(req.params.designId), m.businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    return row(r);
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/designs", async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = await parse(req.body, m.businessId);
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO marketing_designs (business_id, kind, format, theme, fields_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [m.businessId, b.kind, b.format, b.theme, crypto.encrypt(JSON.stringify(b.fields)), m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "design.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "design", resourceId: id, ip: req.ip, metadata: { kind: b.kind, format: b.format } });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; designId: string } }>("/api/businesses/:id/designs/:designId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.designId);
    const b = await parse(req.body, m.businessId);
    const r = await db.query("UPDATE marketing_designs SET kind = $3, format = $4, theme = $5, fields_enc = $6, updated_at = now() WHERE id = $1 AND business_id = $2", [
      id, m.businessId, b.kind, b.format, b.theme, crypto.encrypt(JSON.stringify(b.fields)),
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "design.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "design", resourceId: id, ip: req.ip, metadata: { kind: b.kind, format: b.format } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; designId: string } }>("/api/businesses/:id/designs/:designId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.designId);
    const r = await db.query("DELETE FROM marketing_designs WHERE id = $1 AND business_id = $2", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "design.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "design", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- Your photos (a library for designs; owner, admins and managers) ----

  app.get<{ Params: { id: string } }>("/api/businesses/:id/photos", async (req) => {
    const m = await member(req, req.params.id);
    const rows = (await db.query("SELECT id, width, height, created_at FROM business_photos WHERE business_id = $1 ORDER BY created_at DESC", [m.businessId])).rows;
    await recordAudit(db, { action: "photo.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "photo", ip: req.ip, metadata: { count: rows.length } });
    return { photos: rows.map((r) => ({ id: r.id, width: r.width, height: r.height, createdAt: r.created_at })), limit: PHOTO_LIMIT };
  });

  /** The photo (or its thumbnail with ?size=thumb), for the design studio. */
  app.get<{ Params: { id: string; photoId: string }; Querystring: { size?: string } }>("/api/businesses/:id/photos/:photoId", async (req, reply) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.photoId);
    const thumb = req.query.size === "thumb";
    const r = (await db.query(`SELECT ${thumb ? "thumb_enc" : "jpeg_enc"} AS f FROM business_photos WHERE id = $1 AND business_id = $2`, [id, m.businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "photo.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "photo", resourceId: id, ip: req.ip, metadata: { thumb } });
    return reply.header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").type("image/jpeg").send(crypto.openFile(r.f));
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/photos", { bodyLimit: 7_800_000, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = photoBody.parse(req.body);
    const img = jpegFrom(b.image, PHOTO_MAX_BYTES);
    const th = jpegFrom(b.thumb, THUMB_MAX_BYTES);
    const count = Number((await db.query("SELECT count(*) AS n FROM business_photos WHERE business_id = $1", [m.businessId])).rows[0].n);
    if (count >= PHOTO_LIMIT) throw new HttpError(400, "too_many", `You have ${PHOTO_LIMIT} photos, the most there's room for. Remove some first.`);
    const id = (
      await db.query<{ id: string }>("INSERT INTO business_photos (business_id, width, height, jpeg_enc, thumb_enc, added_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [
        m.businessId, img.width, img.height, crypto.sealFile(img.bytes), crypto.sealFile(th.bytes), m.userId,
      ])
    ).rows[0]!.id;
    await recordAudit(db, { action: "photo.add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "photo", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id, width: img.width, height: img.height });
  });

  app.delete<{ Params: { id: string; photoId: string } }>("/api/businesses/:id/photos/:photoId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.photoId);
    const r = await db.query("DELETE FROM business_photos WHERE id = $1 AND business_id = $2", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "photo.remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "photo", resourceId: id, ip: req.ip });
    return { ok: true };
  });
}
