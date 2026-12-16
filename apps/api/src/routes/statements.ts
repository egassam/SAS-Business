import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { buildStatement, statementFileName, statementPdf } from "../statements.js";
import type { PortalCtx } from "./portal-pay.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the dates.");
const MAX_DAYS = 3 * 366;

/** Owner settings for statements: the business's tax ID and NPI, its address, and each provider's license and NPI. */
export function registerStatementSettings(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
  app.get<{ Params: { id: string } }>("/api/businesses/:id/statement-settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (await db.query("SELECT statement_tax_id_enc, statement_npi, invoice_from_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const providers = (
      await db.query(
        "SELECT u.id, u.name_enc, m.license_number, m.provider_npi FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk') ORDER BY m.created_at",
        [m.businessId],
      )
    ).rows;
    return {
      taxId: dec(b.statement_tax_id_enc),
      npi: b.statement_npi ?? "",
      address: dec(b.invoice_from_enc),
      providers: providers.map((p) => ({ userId: p.id, name: dec(p.name_enc), license: p.license_number ?? "", npi: p.provider_npi ?? "" })),
    };
  });

  const npi = z.string().trim().regex(/^(\d{10})?$/, "An NPI is 10 digits.");
  app.put<{ Params: { id: string } }>("/api/businesses/:id/statement-settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z
      .object({
        taxId: z.string().trim().max(40, "Keep the tax ID under 40 characters."),
        npi,
        address: z.string().trim().max(500, "Keep the address under 500 characters."),
        providers: z.array(z.object({ userId: z.uuid(), license: z.string().trim().max(80, "Keep license numbers under 80 characters."), npi })).max(200),
      })
      .parse(req.body);
    await db.query("UPDATE businesses SET statement_tax_id_enc = $2, statement_npi = $3, invoice_from_enc = $4 WHERE id = $1", [
      m.businessId, b.taxId ? crypto.encrypt(b.taxId) : null, b.npi || null, b.address ? crypto.encrypt(b.address) : null,
    ]);
    for (const p of b.providers) {
      await db.query("UPDATE memberships SET license_number = $3, provider_npi = $4 WHERE business_id = $1 AND user_id = $2", [m.businessId, p.userId, p.license || null, p.npi || null]);
    }
    await recordAudit(db, { action: "statement.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { providers: b.providers.length } });
    return { ok: true };
  });
}

/** The client portal: a statement for insurance, per person, for a date range; on screen or as a PDF. */
export function registerPortalStatements(app: FastifyInstance, ctx: PortalCtx): void {
  const { db, crypto } = ctx;
  const load = async (req: FastifyRequest) => {
    const { slug } = z.object({ slug: z.string().min(1).max(60) }).parse(req.params);
    const b = await ctx.business(slug);
    const s = await ctx.session(req, b);
    const q = z.object({ clientId: z.uuid(), from: day, to: day }).parse(req.query);
    // Only the people this sign-in covers.
    if (!s.clients.some((c) => c.id === q.clientId)) throw new HttpError(404, "not_found");
    if (q.from > q.to) throw new HttpError(400, "invalid_input", "The first date must be on or before the last date.");
    if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > MAX_DAYS) throw new HttpError(400, "invalid_input", "Choose up to 3 years at a time.");
    const today = utcToZoned(Date.now(), (await db.query("SELECT timezone FROM businesses WHERE id = $1", [b.id])).rows[0].timezone).date;
    if (q.from > today) throw new HttpError(400, "invalid_input", "Choose dates up to today.");
    return { b, q, statement: await buildStatement(db, crypto, b.id, q.clientId, q.from, q.to < today ? q.to : today) };
  };

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/statement", async (req) => {
    const { b, q, statement } = await load(req);
    await recordAudit(db, { action: "portal.statement_view", outcome: "success", businessId: b.id, resourceType: "client", resourceId: q.clientId, ip: req.ip, metadata: { lines: statement.lines.length } });
    return statement;
  });

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/statement/pdf", async (req, reply) => {
    const { b, q, statement } = await load(req);
    const l = (await db.query<{ logo: Buffer | null; logo_mime: string | null }>("SELECT logo, logo_mime FROM businesses WHERE id = $1", [b.id])).rows[0];
    const pdf = await statementPdf(statement, l?.logo && l.logo_mime ? { bytes: l.logo, mime: l.logo_mime } : null);
    await recordAudit(db, { action: "portal.statement_download", outcome: "success", businessId: b.id, resourceType: "client", resourceId: q.clientId, ip: req.ip, metadata: { lines: statement.lines.length } });
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${statementFileName(statement)}"`)
      .header("Cache-Control", "no-store")
      .send(pdf);
  });
}
