import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { EST_FILING_STATUSES, can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { DEFAULT_PERSON, estTaxDue, estTaxSettings, estTaxSummary } from "../estimated-tax.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const yearParam = (v: string) => {
  const r = z.coerce.number().int().min(2000).max(2100).safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const money = z.number().int().min(0).max(1e11);

const settingsBody = z.object({
  method: z.enum(["projection", "safe_harbor"], { message: "Choose how to work it out." }),
  stateRateBps: z.number().int().min(0, "Enter a state rate from 0% to 20%.").max(2000, "Enter a state rate from 0% to 20%."),
  people: z
    .array(
      z.object({
        idx: z.number().int().min(0).max(50),
        status: z.enum(EST_FILING_STATUSES as [string, ...string[]], { message: "Choose a filing status." }),
        otherIncome: money.default(0),
        otherDeductions: money.default(0),
        lastYearTax: money.nullable().default(null),
        lastYearIncome: money.default(0),
        withholding: money.default(0),
      }),
    )
    .max(50),
});

/**
 * Quarterly estimated taxes (Replace QuickBooks part 7, owner 2026-12-16). Seeing it needs finance:read (owner,
 * managers, bookkeepers, accountants); changing the choices or recording payments needs finance:write. Each
 * person's filing status, other income and last year's tax are encrypted; audits carry ids, the year and counts.
 */
export function registerEstimatedTax(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const member = async (req: Parameters<typeof requireMembership>[1], id: string, need: "finance:read" | "finance:write" | "business:manage") => {
    const m = await requireMembership(db, req, id, null);
    if (!can(m.role, need)) throw new HttpError(403, "forbidden");
    return m;
  };

  app.get<{ Params: { id: string; year: string } }>("/api/businesses/:id/estimated-tax/:year", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const year = yearParam(req.params.year);
    const s = await estTaxSummary(db, crypto, m.businessId, year);
    await recordAudit(db, { action: "est_tax.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { year } });
    return s;
  });

  app.put<{ Params: { id: string; year: string } }>("/api/businesses/:id/estimated-tax/:year", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const year = yearParam(req.params.year);
    const b = settingsBody.parse(req.body);
    const before = await estTaxSettings(db, crypto, m.businessId, year);
    const people = { ...before.people };
    for (const p of b.people) {
      const { idx, ...rest } = p;
      people[String(idx)] = { ...DEFAULT_PERSON, ...rest } as typeof DEFAULT_PERSON;
    }
    await db.query(
      `INSERT INTO est_tax_settings (business_id, year, method, state_rate_bps, people_enc, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (business_id, year) DO UPDATE SET method = $3, state_rate_bps = $4, people_enc = $5, updated_by = $6, updated_at = now()`,
      [m.businessId, year, b.method, b.stateRateBps, crypto.encrypt(JSON.stringify(people)), m.userId],
    );
    await recordAudit(db, { action: "est_tax.settings_save", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { year, method: b.method, people: b.people.length } });
    return estTaxSummary(db, crypto, m.businessId, year);
  });

  app.post<{ Params: { id: string; year: string } }>("/api/businesses/:id/estimated-tax/:year/payments", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const year = yearParam(req.params.year);
    const b = z
      .object({
        quarter: z.number().int().min(1, "Choose the quarter.").max(4, "Choose the quarter."),
        ownerIdx: z.number().int().min(0).max(50).default(0),
        kind: z.enum(["federal", "state"], { message: "Choose federal or state." }),
        paidOn: day,
        amountCents: z.number().int().min(1, "Enter the amount.").max(1e11),
      })
      .parse(req.body);
    const id = (
      await db.query(
        "INSERT INTO est_tax_payments (business_id, year, quarter, owner_idx, kind, paid_on, amount_cents, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
        [m.businessId, year, b.quarter, b.ownerIdx, b.kind, b.paidOn, b.amountCents, m.userId],
      )
    ).rows[0].id;
    await recordAudit(db, { action: "est_tax.payment_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "est_tax_payment", resourceId: id, metadata: { year, quarter: b.quarter, kind: b.kind, amountCents: b.amountCents } });
    return { id };
  });

  app.delete<{ Params: { id: string; year: string; paymentId: string } }>("/api/businesses/:id/estimated-tax/:year/payments/:paymentId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const year = yearParam(req.params.year);
    const pid = z.uuid().safeParse(req.params.paymentId);
    if (!pid.success) throw new HttpError(404, "not_found");
    const r = await db.query("UPDATE est_tax_payments SET deleted_at = now() WHERE id = $1 AND business_id = $2 AND year = $3 AND deleted_at IS NULL", [pid.data, m.businessId, year]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "est_tax.payment_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "est_tax_payment", resourceId: pid.data, metadata: { year } });
    return { ok: true };
  });

  /** For the owner's home card: the quarter to pay now, or null. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/estimated-tax-due", async (req) => {
    const m = await member(req, req.params.id, "business:manage");
    return { due: await estTaxDue(db, crypto, m.businessId) };
  });
}
