import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { TAX_TABLE_SETS, carryForwardOptions, checkTaxTableSet, newerTaxTables, needsCloserLook, nextYearMissing, runTaxExample, taxApprovalProblem, taxTableName, taxTableSet, utcToZoned, type TaxApproval } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { Db } from "../db.js";

type Q = Pick<Db, "query">;

/** This business's approvals of tax table versions. */
export async function taxApprovals(q: Q, businessId: string): Promise<TaxApproval[]> {
  return (
    await q.query<{ table_id: string; revision: number; carried_from: string | null }>("SELECT table_id, revision, carried_from FROM payroll_tax_approvals WHERE business_id = $1", [businessId])
  ).rows.map((r) => ({ tableId: r.table_id, revision: r.revision, carriedFrom: r.carried_from }));
}

/** Refuses a pay run while any tax table it needs isn't approved. */
export async function requireTaxApproval(q: Q, businessId: string, payDate: string, workStates: string[]): Promise<void> {
  const problem = taxApprovalProblem(payDate, workStates, await taxApprovals(q, businessId));
  if (problem) throw new HttpError(409, "payroll_tax_tables", problem);
}

/** States the business's current employees work in (state codes only; no employee details). */
export async function workStates(q: Q, businessId: string): Promise<string[]> {
  return (await q.query<{ work_state: string }>("SELECT DISTINCT work_state FROM payroll_people WHERE business_id = $1 AND kind = 'employee' AND end_date IS NULL", [businessId])).rows.map((r) => r.work_state);
}

/** Tax tables: what's in each version, where it came from, its worked examples rerun live, and this business's approval. */
/** The website's list of the newest tax tables, fetched at most every 6 hours (computer installs only). */
function updateChecker(url: string | undefined) {
  let cached: { at: number; newer: string[] } | null = null;
  return async (): Promise<string[]> => {
    if (!url) return [];
    if (cached && Date.now() - cached.at < 6 * 3600_000) return cached.newer;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
      const newer = res.ok ? newerTaxTables(await res.json()) : [];
      cached = { at: Date.now(), newer };
      return newer;
    } catch {
      return cached?.newer ?? [];
    }
  };
}

export async function registerPayrollTaxes(app: FastifyInstance, { db, updateUrl }: { db: Db; updateUrl?: string }): Promise<void> {
  const newerOnWebsite = updateChecker(updateUrl);
  const todayOf = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };

  app.get<{ Params: { id: string } }>("/api/businesses/:id/payroll/tax-tables", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const states = await workStates(db, m.businessId);
    const today = await todayOf(m.businessId);
    const approvals = (
      await db.query<{ table_id: string; revision: number; carried_from: string | null; approved_role: string; approved_at: Date; mine: boolean }>(
        "SELECT table_id, revision, carried_from, approved_role, approved_at, approved_by = $2 AS mine FROM payroll_tax_approvals WHERE business_id = $1",
        [m.businessId, m.userId],
      )
    ).rows;
    const tables = TAX_TABLE_SETS.map((s) => {
      const prev = taxTableSet(`${s.jurisdiction}-${s.year - 1}`);
      const { checks, allMatch } = checkTaxTableSet(s);
      const a = approvals.find((x) => x.table_id === s.id && !x.carried_from);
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
        carriedFrom: s.carriedFrom ? taxTableName(taxTableSet(s.carriedFrom)!) : null,
        closerLook: needsCloserLook(s),
        checks: checks.map((c, i) => ({ ...c, previousCents: prev ? runTaxExample(prev, s.examples[i]!) : null })),
        allMatch,
        needed: s.jurisdiction === "US" || states.includes(s.jurisdiction),
        approval: a ? { revision: a.revision, current: a.revision === s.revision, role: a.approved_role, at: a.approved_at.toISOString(), byYou: a.mine } : null,
      };
    }).sort((x, y) => Number(y.needed) - Number(x.needed) || Number(x.jurisdiction !== "US") - Number(y.jurisdiction !== "US") || x.name.localeCompare(y.name) || y.year - x.year);
    await recordAudit(db, { action: "payroll.tax_tables_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    const keep = carryForwardOptions(today, states, approvals.map((a) => ({ tableId: a.table_id, revision: a.revision, carriedFrom: a.carried_from }))).map((o) => {
      const a = approvals.find((x) => x.table_id === o.id && x.carried_from === o.fromId);
      return { ...o, keptBy: a ? { role: a.approved_role, at: a.approved_at.toISOString(), byYou: a.mine } : null };
    });
    return { tables, keep, nextYear: nextYearMissing(today, states), updateReady: await newerOnWebsite() };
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
       ON CONFLICT (business_id, table_id) DO UPDATE SET revision = EXCLUDED.revision, carried_from = NULL, approved_by = EXCLUDED.approved_by, approved_role = EXCLUDED.approved_role, approved_at = now()`,
      [m.businessId, s.id, s.revision, m.userId, m.role],
    );
    await recordAudit(db, { action: "payroll.tax_table_approve", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_tax_table", resourceId: s.id, ip: req.ip, metadata: { revision: s.revision } });
    return { ok: true };
  });

  /** Keep using last year's tables for a state that has none in the app for this year. */
  app.post<{ Params: { id: string; tableId: string } }>("/api/businesses/:id/payroll/tax-tables/:tableId/keep", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const options = carryForwardOptions(await todayOf(m.businessId), await workStates(db, m.businessId), await taxApprovals(db, m.businessId));
    const o = options.find((x) => x.id === req.params.tableId);
    if (!o) throw new HttpError(404, "not_found");
    if (!o.fromApproved) throw new HttpError(409, "tax_table_not_approved", `Approve ${o.fromName} first.`);
    await db.query(
      `INSERT INTO payroll_tax_approvals (business_id, table_id, revision, carried_from, approved_by, approved_role) VALUES ($1,$2,0,$3,$4,$5)
       ON CONFLICT (business_id, table_id) DO UPDATE SET revision = 0, carried_from = EXCLUDED.carried_from, approved_by = EXCLUDED.approved_by, approved_role = EXCLUDED.approved_role, approved_at = now()`,
      [m.businessId, o.id, o.fromId, m.userId, m.role],
    );
    await recordAudit(db, { action: "payroll.tax_table_keep", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_tax_table", resourceId: o.id, ip: req.ip, metadata: { from: o.fromId } });
    return { ok: true };
  });
}
