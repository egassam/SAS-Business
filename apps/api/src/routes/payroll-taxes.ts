import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { TAX_TABLE_SETS, checkTaxTableSet, nextYearMissing, runTaxExample, taxApprovalProblem, taxTableName, taxTableSet, utcToZoned, type TaxApproval } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { Db } from "../db.js";

type Q = Pick<Db, "query">;

/** This business's approvals of tax table versions. */
export async function taxApprovals(q: Q, businessId: string): Promise<TaxApproval[]> {
  return (await q.query<{ table_id: string; revision: number }>("SELECT table_id, revision FROM payroll_tax_approvals WHERE business_id = $1", [businessId])).rows.map((r) => ({ tableId: r.table_id, revision: r.revision }));
}

/** Refuses a pay run while any tax table it needs isn't approved. */
export async function requireTaxApproval(q: Q, businessId: string, payDate: string, workStates: string[]): Promise<void> {
  const problem = taxApprovalProblem(payDate, workStates, await taxApprovals(q, businessId));
  if (problem) throw new HttpError(409, "payroll_tax_tables", problem);
}

/** States the business's current employees work in (state codes only; no employee details). */
async function workStates(q: Q, businessId: string): Promise<string[]> {
  return (await q.query<{ work_state: string }>("SELECT DISTINCT work_state FROM payroll_people WHERE business_id = $1 AND kind = 'employee' AND end_date IS NULL", [businessId])).rows.map((r) => r.work_state);
}

/** Tax tables: what's in each version, where it came from, its worked examples rerun live, and this business's approval. */
export async function registerPayrollTaxes(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
  app.get<{ Params: { id: string } }>("/api/businesses/:id/payroll/tax-tables", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const states = await workStates(db, m.businessId);
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    const today = utcToZoned(Date.now(), tz).date;
    const approvals = (
      await db.query<{ table_id: string; revision: number; approved_role: string; approved_at: Date; mine: boolean }>(
        "SELECT table_id, revision, approved_role, approved_at, approved_by = $2 AS mine FROM payroll_tax_approvals WHERE business_id = $1",
        [m.businessId, m.userId],
      )
    ).rows;
    const tables = TAX_TABLE_SETS.map((s) => {
      const prev = taxTableSet(`${s.jurisdiction}-${s.year - 1}`);
      const { checks, allMatch } = checkTaxTableSet(s);
      const a = approvals.find((x) => x.table_id === s.id);
      return {
        id: s.id,
        name: taxTableName(s),
        jurisdiction: s.jurisdiction,
        year: s.year,
        revision: s.revision,
        added: s.added,
        source: s.source,
        url: s.url,
        summary: s.summary,
        changes: s.changes,
        checks: checks.map((c, i) => ({ ...c, previousCents: prev ? runTaxExample(prev, s.examples[i]!) : null })),
        allMatch,
        needed: s.jurisdiction === "US" || states.includes(s.jurisdiction),
        approval: a ? { revision: a.revision, current: a.revision === s.revision, role: a.approved_role, at: a.approved_at.toISOString(), byYou: a.mine } : null,
      };
    }).sort((x, y) => Number(y.needed) - Number(x.needed) || Number(x.jurisdiction !== "US") - Number(y.jurisdiction !== "US") || x.name.localeCompare(y.name) || y.year - x.year);
    await recordAudit(db, { action: "payroll.tax_tables_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { tables, nextYear: nextYearMissing(today, states) };
  });

  app.post<{ Params: { id: string; tableId: string } }>("/api/businesses/:id/payroll/tax-tables/:tableId/approve", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const s = taxTableSet(req.params.tableId);
    if (!s) throw new HttpError(404, "not_found");
    const b = z.object({ revision: z.number().int().min(1) }).parse(req.body);
    if (b.revision !== s.revision) throw new HttpError(409, "tax_table_changed", "These tables were updated since you opened them. Look them over again.");
    if (!checkTaxTableSet(s).allMatch) throw new HttpError(409, "tax_table_check", "These tables don't match their worked examples, so they can't be approved.");
    await db.query(
      `INSERT INTO payroll_tax_approvals (business_id, table_id, revision, approved_by, approved_role) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (business_id, table_id) DO UPDATE SET revision = EXCLUDED.revision, approved_by = EXCLUDED.approved_by, approved_role = EXCLUDED.approved_role, approved_at = now()`,
      [m.businessId, s.id, s.revision, m.userId, m.role],
    );
    await recordAudit(db, { action: "payroll.tax_table_approve", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_tax_table", resourceId: s.id, ip: req.ip, metadata: { revision: s.revision } });
    return { ok: true };
  });
}
