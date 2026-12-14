import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { OWN_RATE_KINDS, PAYROLL_STATE_CODES, PAYROLL_STATES, READY_TAX_TABLE_SETS, appCalculates, carryForwardOptions, ownIncomeLabel, ownRateProblem, statesNeedingTables, type OwnTaxRate, checkTaxTableSet, needsCloserLook, nextYearMissing, runTaxExample, taxApprovalProblem, taxTableName, taxTableSet, utcToZoned, type TaxApproval } from "@sas/core";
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

/** The business's own state and local tax rates (payroll-own-rates.ts). */
export async function ownRates(q: Q, businessId: string): Promise<OwnTaxRate[]> {
  return (
    await q.query<{ id: string; state: string; kind: OwnTaxRate["kind"]; label: string; rate_ppm: number; wage_base_cents: string; everyone: boolean }>(
      "SELECT id, state, kind, label, rate_ppm, wage_base_cents, everyone FROM payroll_own_rates WHERE business_id = $1 ORDER BY state, kind, label",
      [businessId],
    )
  ).rows.map((r) => ({ id: r.id, state: r.state, kind: r.kind, label: r.label, ratePpm: r.rate_ppm, wageBaseCents: Number(r.wage_base_cents), everyone: r.everyone }));
}

/** Refuses a pay run while any tax table it needs isn't approved. States where the business's own income rate is used need no tables. */
export async function requireTaxApproval(q: Q, businessId: string, payDate: string, workStates: string[]): Promise<void> {
  const problem = taxApprovalProblem(payDate, statesNeedingTables(workStates, await ownRates(q, businessId)), await taxApprovals(q, businessId));
  if (problem) throw new HttpError(409, "payroll_tax_tables", problem);
}

/** States the business's current employees work in (state codes only; no employee details). */
export async function allWorkStates(q: Q, businessId: string): Promise<string[]> {
  return (await q.query<{ work_state: string }>("SELECT DISTINCT work_state FROM payroll_people WHERE business_id = $1 AND kind = 'employee' AND end_date IS NULL", [businessId])).rows.map((r) => r.work_state);
}

/** Work states whose tables the business uses: all but those where its own income rate replaces the app's numbers. */
export async function workStates(q: Q, businessId: string): Promise<string[]> {
  return statesNeedingTables(await allWorkStates(q, businessId), await ownRates(q, businessId));
}

/** Tax tables: what's in each version, where it came from, its worked examples rerun live, and this business's approval. */
export async function registerPayrollTaxes(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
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
    const tables = READY_TAX_TABLE_SETS.map((s) => {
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
    return { tables, keep, nextYear: nextYearMissing(today, states) };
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

  // ---- The business's own state and local rates ----
  const rateBody = z.object({
    state: z.enum(PAYROLL_STATE_CODES as [string, ...string[]]),
    kind: z.enum(OWN_RATE_KINDS),
    label: z.string().trim().max(60).default(""),
    ratePpm: z.number().int().min(0).max(200_000),
    wageBaseCents: z.number().int().min(0).max(100_000_000_00).default(0),
    everyone: z.boolean().default(true),
  });
  const cleanRate = (b: z.infer<typeof rateBody>): Omit<OwnTaxRate, "id"> => (b.kind === "income" ? { ...b, label: ownIncomeLabel(b.state), everyone: true } : b);

  app.get<{ Params: { id: string } }>("/api/businesses/:id/payroll/own-rates", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const rates = await ownRates(db, m.businessId);
    await recordAudit(db, { action: "payroll.own_rates_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { rates, states: PAYROLL_STATES.map((s) => ({ code: s.code, name: s.name, ready: s.status === "ready", note: appCalculates(s.code) })), workStates: await allWorkStates(db, m.businessId) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/payroll/own-rates", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const r = cleanRate(rateBody.parse(req.body));
    const problem = ownRateProblem(r, await ownRates(db, m.businessId));
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const id = (
      await db.query<{ id: string }>("INSERT INTO payroll_own_rates (business_id, state, kind, label, rate_ppm, wage_base_cents, everyone) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [
        m.businessId, r.state, r.kind, r.label, r.ratePpm, r.wageBaseCents, r.everyone,
      ])
    ).rows[0]!.id;
    await recordAudit(db, { action: "payroll.own_rate_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_own_rate", resourceId: id, ip: req.ip, metadata: { state: r.state, kind: r.kind } });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; rateId: string } }>("/api/businesses/:id/payroll/own-rates/:rateId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const all = await ownRates(db, m.businessId);
    const current = all.find((x) => x.id === req.params.rateId);
    if (!current) throw new HttpError(404, "not_found");
    const r = cleanRate(rateBody.parse(req.body));
    const problem = ownRateProblem(r, all.filter((x) => x.id !== current.id));
    if (problem) throw new HttpError(400, "invalid_input", problem);
    await db.query("UPDATE payroll_own_rates SET state = $2, kind = $3, label = $4, rate_ppm = $5, wage_base_cents = $6, everyone = $7, updated_at = now() WHERE id = $1", [
      current.id, r.state, r.kind, r.label, r.ratePpm, r.wageBaseCents, r.everyone,
    ]);
    await recordAudit(db, { action: "payroll.own_rate_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_own_rate", resourceId: current.id, ip: req.ip, metadata: { state: r.state, kind: r.kind } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; rateId: string } }>("/api/businesses/:id/payroll/own-rates/:rateId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "payroll:taxes");
    const current = (await ownRates(db, m.businessId)).find((x) => x.id === req.params.rateId);
    if (!current) throw new HttpError(404, "not_found");
    await db.query("DELETE FROM payroll_own_rates WHERE id = $1", [current.id]);
    await recordAudit(db, { action: "payroll.own_rate_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_own_rate", resourceId: current.id, ip: req.ip, metadata: { state: current.state, kind: current.kind } });
    return { ok: true };
  });
}
