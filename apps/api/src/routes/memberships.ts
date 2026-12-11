import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import QRCode from "qrcode";
import { randomBytes } from "node:crypto";
import {
  MAX_GRACE_DAYS,
  MEMBER_STATUS_LABEL,
  PLAN_NAME_MAX,
  WAIVER_MAX,
  addDays,
  can,
  cancelsEarly,
  defaultMembershipWaiver,
  describePlan,
  getsDiscount,
  mayEnter,
  memberStatus,
  minTermEnd,
  monthOf,
  newMemberCode,
  normalizeMemberCode,
  periodCents,
  periodStart,
  planMaxPeople,
  planTerms,
  utcToZoned,
  validatePlan,
  type MemberStatus,
  type MembershipPeriod,
  type PlanFamily,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { emailMember } from "./membership-billing.js";
import { HttpError, requireMembership } from "../auth.js";
import { visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

/**
 * Memberships (owner, 2026-12-11). Plans the owner makes; members signed up at the desk, agreeing to the
 * plan's terms and the business's membership agreement and waiver (a generic one the owner can change or
 * replace); dues recorded by hand at checkout (sale line kind "membership"), with what is due and who is
 * behind; freezing and cancelling (staff can always do both); and a check-in screen that finds a member by
 * name or by the QR code on their card and counts visits.
 *
 * Who sees a membership: in a business where HIPAA applies (the owner's setting), the client privacy rules
 * (each provider their own clients, the front desk a limited view); where it does not, everyone who sells.
 * Every read and change is audited with ids only. Check-in codes are kept encrypted, found by keyed hash.
 *
 * Billing periods are counted from `billing_anchor`; charges are added when their day comes, whenever the
 * business's memberships are looked at (no charges while frozen, none after a cancellation's last day).
 */

type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const cents = z.number().int().min(0).max(10_000_000);

const planBody = z.object({
  name: z.string().trim().min(1, "Name the plan.").max(PLAN_NAME_MAX),
  access: z.enum(["unlimited", "visits"]),
  visitsPerMonth: z.number().int().min(1).max(100).nullable().optional(),
  period: z.enum(["month", "year"]),
  priceCents: cents,
  signupFeeCents: cents.default(0),
  minTermMonths: z.number().int().min(0).max(36).default(0),
  earlyCancelFeeCents: cents.default(0),
  discountPercent: z.number().int().min(0).max(100).default(0),
  family: z.enum(["none", "addon", "flat"]).default("none"),
  addonCents: cents.default(0),
  maxPeople: z.number().int().min(1).max(12).default(1),
  taxable: z.boolean().default(false),
  active: z.boolean().default(true),
  /** Offered on the public Join page (owner, 2026-12-11). */
  online: z.boolean().default(false),
  /** Group classes: not included, included, or included with each class using a visit. */
  classes: z.enum(["none", "free", "visit"]).default("none"),
});

export interface PlanRow {
  id: string; name: string; access: "unlimited" | "visits"; visits_per_month: number | null; period: MembershipPeriod; price_cents: number;
  signup_fee_cents: number; min_term_months: number; early_cancel_fee_cents: number; discount_percent: number; family: PlanFamily;
  addon_cents: number; max_people: number; taxable: boolean; active: boolean; online: boolean; classes: "none" | "free" | "visit";
}

export const planOut = (p: PlanRow) => {
  const input = planInput(p);
  return { id: p.id, ...input, active: p.active, online: p.online, summary: describePlan(input), terms: planTerms(input) };
};

export function planInput(p: PlanRow) {
  return {
    name: p.name, access: p.access, visitsPerMonth: p.visits_per_month, period: p.period, priceCents: p.price_cents, signupFeeCents: p.signup_fee_cents,
    minTermMonths: p.min_term_months, earlyCancelFeeCents: p.early_cancel_fee_cents, discountPercent: p.discount_percent, family: p.family,
    addonCents: p.addon_cents, maxPeople: p.max_people, taxable: p.taxable, classes: p.classes,
  };
}

export interface AccountRow {
  id: string; plan_id: string; client_id: string; period: MembershipPeriod; price_cents: number; addon_cents: number; early_cancel_fee_cents: number;
  taxable: boolean; start_date: string; min_term_end: string | null; periods_charged: number; frozen_at: Date | null; frozen_on: string | null;
  frozen_until: string | null; billing_anchor: string; cancelled_at: Date | null; ends_on: string | null; family: PlanFamily;
  freeze_from: string | null; freeze_to: string | null;
}

export const ACCOUNT_COLS = `a.id, a.plan_id, a.client_id, a.period, a.price_cents, a.addon_cents, a.early_cancel_fee_cents, a.taxable, a.start_date::text,
  a.min_term_end::text, a.periods_charged, a.frozen_at, a.frozen_on::text, a.frozen_until::text, a.billing_anchor::text, a.cancelled_at, a.ends_on::text,
  p.family, a.freeze_from::text, a.freeze_to::text`;

/** The business's "today" (its own time zone). */
export async function businessToday(db: Q, businessId: string): Promise<string> {
  const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  return utcToZoned(Date.now(), tz).date;
}

/** The last day already charged for, or the day before billing starts when nothing is. */
export function paidThrough(a: Pick<AccountRow, "billing_anchor" | "period" | "periods_charged">): string {
  return addDays(periodStart(a.billing_anchor, a.period, a.periods_charged), -1);
}

/**
 * Adds the charges whose day has come, and ends freezes whose last day has passed, for one membership.
 * Safe to run at any time and more than once (each period is charged once).
 */
async function catchUpAccount(db: Q, businessId: string, a: AccountRow, today: string): Promise<void> {
  if (!a.frozen_at && a.freeze_from && a.freeze_from <= today && !(a.ends_on && a.ends_on < a.freeze_from)) {
    // A freeze approved for later starts on its day (no charges for periods that start from then on).
    await db.query("UPDATE member_accounts SET frozen_at = now(), frozen_on = freeze_from, frozen_until = freeze_to, freeze_from = NULL, freeze_to = NULL WHERE id = $1", [a.id]);
    Object.assign(a, { frozen_at: new Date(), frozen_on: a.freeze_from, frozen_until: a.freeze_to, freeze_from: null, freeze_to: null });
  }
  if (a.frozen_at && a.frozen_until && a.frozen_until <= today) {
    // The freeze is over: billing starts again from the day it ended, or after what was already paid for.
    const through = paidThrough(a);
    const anchor = a.frozen_until > through ? a.frozen_until : addDays(through, 1);
    await db.query("UPDATE member_accounts SET frozen_at = NULL, frozen_on = NULL, frozen_until = NULL, billing_anchor = $2, periods_charged = 0 WHERE id = $1", [a.id, anchor]);
    Object.assign(a, { frozen_at: null, frozen_on: null, frozen_until: null, billing_anchor: anchor, periods_charged: 0 });
  }
  if (a.frozen_at) return;
  const people = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM membership_members WHERE account_id = $1 AND removed_at IS NULL", [a.id])).rows[0]!.n;
  let n = a.periods_charged;
  for (let guard = 0; guard < 120; guard++) {
    const start = periodStart(a.billing_anchor, a.period, n);
    if (start > today || (a.ends_on && start > a.ends_on)) break;
    const end = addDays(periodStart(a.billing_anchor, a.period, n + 1), -1);
    await db.query(
      `INSERT INTO membership_charges (business_id, account_id, kind, period_start, period_end, due_date, cents, taxable)
       VALUES ($1,$2,'period',$3,$4,$3,$5,$6) ON CONFLICT DO NOTHING`,
      [businessId, a.id, start, end, periodCents({ priceCents: a.price_cents, family: a.family, addonCents: a.addon_cents }, people), a.taxable],
    );
    n++;
  }
  if (n !== a.periods_charged) {
    await db.query("UPDATE member_accounts SET periods_charged = $2 WHERE id = $1", [a.id, n]);
    a.periods_charged = n;
  }
}

/** Brings every membership of the business (or just one) up to date. */
export async function catchUp(db: Q, businessId: string, today: string, accountId?: string): Promise<void> {
  const rows = (
    await db.query<AccountRow>(
      `SELECT ${ACCOUNT_COLS} FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id
        WHERE a.business_id = $1 ${accountId ? "AND a.id = $2" : ""} AND (a.ends_on IS NULL OR a.ends_on >= a.billing_anchor)`,
      accountId ? [businessId, accountId] : [businessId],
    )
  ).rows;
  for (const a of rows) await catchUpAccount(db, businessId, a, today);
}

/** Where a membership stands, from its row and its unpaid charges. */
export async function statusOf(db: Q, a: Pick<AccountRow, "id" | "start_date" | "frozen_at" | "ends_on">, today: string, graceDays: number): Promise<MemberStatus> {
  const oldest = (
    await db.query<{ d: string | null }>("SELECT MIN(due_date)::text AS d FROM membership_charges WHERE account_id = $1 AND status = 'due' AND kind IN ('period','signup')", [a.id])
  ).rows[0]!.d;
  return memberStatus({ startDate: a.start_date, frozen: !!a.frozen_at, endsOn: a.ends_on, oldestUnpaid: oldest, today, graceDays });
}

/** The waiver now in use: the newest saved version, or the generic wording. */
export async function currentWaiverOf(db: Q, businessId: string): Promise<{ id: string | null; body: string; isDefault: boolean; updatedAt: string | null }> {
  const w = (await db.query<{ id: string; body: string; is_default: boolean; created_at: Date }>(
    "SELECT id, body, is_default, created_at FROM membership_waivers WHERE business_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
    [businessId],
  )).rows[0];
  if (w) return { id: w.id, body: w.body, isDefault: w.is_default, updatedAt: w.created_at.toISOString() };
  const s = (await db.query<{ name: string; display_name: string | null }>("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0]!;
  return { id: null, body: defaultMembershipWaiver(s.display_name || s.name), isDefault: true, updatedAt: null };
}

/** Whether the client is already on a membership that has not ended. */
export async function onMembership(q: Q, businessId: string, clientId: string, today: string): Promise<boolean> {
  const r = await q.query(
    `SELECT 1 FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id
      WHERE mm.business_id = $1 AND mm.client_id = $2 AND mm.removed_at IS NULL AND (a.ends_on IS NULL OR a.ends_on >= $3)`,
    [businessId, clientId, today],
  );
  return (r.rowCount ?? 0) > 0;
}

/** A check-in code no one in the business has. */
export async function newMemberCodeIn(q: Q, crypto: FieldCrypto, businessId: string): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = newMemberCode((n) => randomBytes(n));
    if (!(await q.query("SELECT 1 FROM membership_members WHERE business_id = $1 AND code_lookup = ANY($2)", [businessId, crypto.lookups(code)])).rowCount) return code;
  }
  throw new HttpError(500, "internal", "Try again.");
}

/**
 * Cancels a membership (brought up to date first), today or at the end of the time already paid for. Before a
 * minimum term is over, the plan's early-cancel fee is added (staff can waive it). actorUserId null: the member.
 */
export async function cancelMembership(
  db: Db,
  a: AccountRow,
  o: { when: "now" | "period_end"; waiveEarlyFee: boolean; actorUserId: string | null; today: string },
): Promise<{ endsOn: string; early: boolean }> {
  const through = paidThrough(a);
  const today = o.today;
  // A membership that has not started yet ends the day before it would have.
  const endsOn = a.start_date > today ? addDays(a.start_date, -1) : o.when === "now" || through < today ? today : through;
  const early = cancelsEarly(a.min_term_end, endsOn) && a.early_cancel_fee_cents > 0;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(
      "UPDATE member_accounts SET cancelled_at = now(), cancelled_by = $2, ends_on = $3, frozen_at = NULL, frozen_until = NULL, freeze_from = NULL, freeze_to = NULL WHERE id = $1 AND cancelled_at IS NULL",
      [a.id, o.actorUserId, endsOn],
    );
    if (!r.rowCount) throw new HttpError(409, "cancelled", "This membership was already cancelled.");
    // Periods that start after the last day are not owed.
    await client.query("UPDATE membership_charges SET status = 'waived', closed_by = $3, closed_at = now() WHERE account_id = $1 AND kind = 'period' AND status = 'due' AND period_start > $2", [a.id, endsOn, o.actorUserId]);
    await client.query("UPDATE membership_freeze_requests SET status = 'declined', decided_at = now() WHERE account_id = $1 AND status = 'pending'", [a.id]);
    if (early) {
      await client.query(
        `INSERT INTO membership_charges (business_id, account_id, kind, due_date, cents, taxable, status, closed_by, closed_at)
         SELECT business_id, $1, 'early_cancel', $2, $3, false, $4, $5, $6 FROM member_accounts WHERE id = $1`,
        [a.id, today, a.early_cancel_fee_cents, o.waiveEarlyFee ? "waived" : "due", o.waiveEarlyFee ? o.actorUserId : null, o.waiveEarlyFee ? new Date() : null],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { endsOn, early };
}

export async function registerMemberships(app: FastifyInstance, { db, crypto, publicUrl }: { db: Db; crypto: FieldCrypto; publicUrl?: string }): Promise<void> {
  /** Selling, signing up, check-in, freezing and cancelling need sales:write; lists also open to bookkeepers; plans and settings are the owner's. */
  async function member(req: FastifyRequest, businessId: string, need: "sell" | "report" | "manage") {
    const m = await requireMembership(db, req, businessId, null);
    const ok = need === "manage" ? can(m.role, "business:manage") : need === "sell" ? can(m.role, "sales:write") : can(m.role, "sales:write") || can(m.role, "finance:read");
    if (!ok) throw new HttpError(403, "forbidden");
    return m;
  }

  async function settingsOf(businessId: string) {
    return (
      await db.query<{ name: string; display_name: string | null; hipaa: boolean; members_cancel_online: boolean; member_grace_days: number }>(
        "SELECT name, display_name, hipaa, members_cancel_online, member_grace_days FROM businesses WHERE id = $1",
        [businessId],
      )
    ).rows[0]!;
  }

  /** SQL: the membership's payer is visible to the user in parameter `$n` (everyone who sells, where HIPAA does not apply). */
  const seesSql = (n: number) => `(NOT b.hipaa OR ${visibleSql("c", n)})`;

  /** A membership of this business that the user may see, or 404. */
  async function requireAccount(m: { businessId: string; userId: string }, accountId: string): Promise<AccountRow> {
    if (!z.uuid().safeParse(accountId).success) throw new HttpError(404, "not_found");
    const a = (
      await db.query<AccountRow>(
        `SELECT ${ACCOUNT_COLS} FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id JOIN clients c ON c.id = a.client_id JOIN businesses b ON b.id = a.business_id
          WHERE a.id = $1 AND a.business_id = $2 AND ${seesSql(3)}`,
        [accountId, m.businessId, m.userId],
      )
    ).rows[0];
    if (!a) throw new HttpError(404, "not_found");
    return a;
  }

  /** A client of this business the user may see (for signing up), or 400. */
  async function requireSeenClient(m: { businessId: string; userId: string }, clientId: string): Promise<void> {
    const ok = await db.query(
      `SELECT 1 FROM clients c JOIN businesses b ON b.id = c.business_id WHERE c.id = $1 AND c.business_id = $2 AND c.archived_at IS NULL AND ${seesSql(3)}`,
      [clientId, m.businessId, m.userId],
    );
    if (!ok.rowCount) throw new HttpError(400, "invalid_input", "Choose a client from this business.");
  }

  const currentWaiver = (businessId: string) => currentWaiverOf(db, businessId);

  const newCode = (q: Q, businessId: string) => newMemberCodeIn(q, crypto, businessId);

  // ---- Settings and waiver ---------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/memberships/settings", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const s = await settingsOf(m.businessId);
    const w = await currentWaiver(m.businessId);
    return {
      cancelOnline: s.members_cancel_online,
      graceDays: s.member_grace_days,
      waiver: { body: w.body, isDefault: w.isDefault, updatedAt: w.updatedAt },
      defaultWaiver: defaultMembershipWaiver(s.display_name || s.name),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/memberships/settings", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = z.object({ cancelOnline: z.boolean(), graceDays: z.number().int().min(0).max(MAX_GRACE_DAYS) }).parse(req.body);
    await db.query("UPDATE businesses SET members_cancel_online = $2, member_grace_days = $3 WHERE id = $1", [m.businessId, b.cancelOnline, b.graceDays]);
    await recordAudit(db, { action: "membership.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { cancelOnline: b.cancelOnline, graceDays: b.graceDays } });
    return { ok: true };
  });

  /** Saves a new version of the agreement (older versions stay: members keep what they signed). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/memberships/waiver", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = z.union([
      z.object({ useDefault: z.literal(true) }),
      z.object({ body: z.string().trim().min(1, "Write the agreement, or use the generic one.").max(WAIVER_MAX, "The agreement is too long.") }),
    ]).parse(req.body);
    const s = await settingsOf(m.businessId);
    const isDefault = "useDefault" in b;
    const body = isDefault ? defaultMembershipWaiver(s.display_name || s.name) : b.body;
    const id = (await db.query<{ id: string }>("INSERT INTO membership_waivers (business_id, body, is_default, created_by) VALUES ($1,$2,$3,$4) RETURNING id", [m.businessId, body, isDefault, m.userId])).rows[0]!.id;
    await recordAudit(db, { action: "membership.waiver_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership_waiver", resourceId: id, ip: req.ip, metadata: { isDefault } });
    return { ok: true };
  });

  // ---- Plans -----------------------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/membership-plans", async (req) => {
    const m = await member(req, req.params.id, "report");
    const rows = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE business_id = $1 ORDER BY active DESC, lower(name)", [m.businessId])).rows;
    return { plans: rows.map(planOut) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/membership-plans", async (req, reply) => {
    const m = await member(req, req.params.id, "manage");
    const b = planBody.parse(req.body);
    const problem = validatePlan(b);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO membership_plans (business_id, name, access, visits_per_month, period, price_cents, signup_fee_cents, min_term_months, early_cancel_fee_cents,
           discount_percent, family, addon_cents, max_people, taxable, active, online, classes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [m.businessId, b.name, b.access, b.access === "visits" ? b.visitsPerMonth : null, b.period, b.priceCents, b.signupFeeCents, b.minTermMonths, b.earlyCancelFeeCents,
          b.discountPercent, b.family, b.family === "addon" ? b.addonCents : 0, planMaxPeople(b), b.taxable, b.active, b.online, b.classes],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "membership_plan.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership_plan", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  /** Changes a plan. Members already on it keep the price they signed up at. */
  app.put<{ Params: { id: string; planId: string } }>("/api/businesses/:id/membership-plans/:planId", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = planBody.parse(req.body);
    const problem = validatePlan(b);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if (!z.uuid().safeParse(req.params.planId).success) throw new HttpError(404, "not_found");
    const r = await db.query(
      `UPDATE membership_plans SET name = $3, access = $4, visits_per_month = $5, period = $6, price_cents = $7, signup_fee_cents = $8, min_term_months = $9,
         early_cancel_fee_cents = $10, discount_percent = $11, family = $12, addon_cents = $13, max_people = $14, taxable = $15, active = $16, online = $17, classes = $18
       WHERE id = $1 AND business_id = $2`,
      [req.params.planId, m.businessId, b.name, b.access, b.access === "visits" ? b.visitsPerMonth : null, b.period, b.priceCents, b.signupFeeCents, b.minTermMonths,
        b.earlyCancelFeeCents, b.discountPercent, b.family, b.family === "addon" ? b.addonCents : 0, planMaxPeople(b), b.taxable, b.active, b.online, b.classes],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "membership_plan.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership_plan", resourceId: req.params.planId, ip: req.ip });
    return { ok: true };
  });

  // ---- Memberships -----------------------------------------------------------------------
  /** Every membership the user may see, with where it stands and what is owed. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/memberships", async (req) => {
    const m = await member(req, req.params.id, "report");
    const today = await businessToday(db, m.businessId);
    await catchUp(db, m.businessId, today);
    const s = await settingsOf(m.businessId);
    const rows = (
      await db.query<AccountRow & { plan_name: string; name_enc: string; people: number; due_cents: number; oldest_due: string | null; next_due: string; payment: string; freeze_asked: boolean }>(
        `SELECT ${ACCOUNT_COLS}, p.name AS plan_name, c.name_enc,
                (SELECT COUNT(*) FROM membership_members mm WHERE mm.account_id = a.id AND mm.removed_at IS NULL)::int AS people,
                COALESCE((SELECT SUM(cents) FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due'), 0)::int AS due_cents,
                (SELECT MIN(due_date)::text FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due' AND ch.kind IN ('period','signup')) AS oldest_due,
                a.payment, EXISTS (SELECT 1 FROM membership_freeze_requests f WHERE f.account_id = a.id AND f.status = 'pending') AS freeze_asked
           FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id JOIN clients c ON c.id = a.client_id JOIN businesses b ON b.id = a.business_id
          WHERE a.business_id = $1 AND ${seesSql(2)}`,
        [m.businessId, m.userId],
      )
    ).rows;
    const out = rows.map((a) => {
      const status = memberStatus({ startDate: a.start_date, frozen: !!a.frozen_at, endsOn: a.ends_on, oldestUnpaid: a.oldest_due, today, graceDays: s.member_grace_days });
      const nextBill = a.frozen_at || (a.ends_on && a.ends_on < periodStart(a.billing_anchor, a.period, a.periods_charged)) ? null : periodStart(a.billing_anchor, a.period, a.periods_charged);
      return {
        id: a.id, clientId: a.client_id, name: crypto.decrypt(a.name_enc), planName: a.plan_name, people: a.people, status, statusLabel: MEMBER_STATUS_LABEL[status],
        dueCents: a.due_cents, oldestDue: a.oldest_due, nextBill, endsOn: a.ends_on, frozenUntil: a.frozen_until, startDate: a.start_date,
        payment: a.payment, freezeAsked: a.freeze_asked,
      };
    });
    out.sort((x, y) => x.name.localeCompare(y.name));
    await recordAudit(db, { action: "membership.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { count: out.length } });
    return { today, graceDays: s.member_grace_days, memberships: out };
  });

  /** Signs a client up at the desk, with the people the membership covers, after they agree to the terms and waiver. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/memberships", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const b = z
      .object({
        planId: z.uuid(),
        clientId: z.uuid(),
        otherClientIds: z.array(z.uuid()).max(11).default([]),
        startDate: date.optional(),
        agreed: z.literal(true, { message: "The member needs to agree to the terms and the waiver." }),
        signedName: z.string().trim().min(2, "The member types their full name to sign.").max(120),
      })
      .parse(req.body);
    const today = await businessToday(db, m.businessId);
    const start = b.startDate ?? today;
    if (start < today) throw new HttpError(400, "invalid_input", "Choose today or a later start date.");
    if (start > addDays(today, 366)) throw new HttpError(400, "invalid_input", "Choose a start date within a year.");
    const plan = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1 AND business_id = $2 AND active", [b.planId, m.businessId])).rows[0];
    if (!plan) throw new HttpError(400, "invalid_input", "Choose a plan.");
    const people = [b.clientId, ...b.otherClientIds];
    if (new Set(people).size !== people.length) throw new HttpError(400, "invalid_input", "Add each person once.");
    if (people.length > (plan.family === "none" ? 1 : plan.max_people)) {
      throw new HttpError(400, "invalid_input", plan.family === "none" ? "This plan covers one person." : `This plan covers up to ${plan.max_people} people.`);
    }
    for (const id of people) await requireSeenClient(m, id);
    const waiver = await currentWaiver(m.businessId);

    const client = await db.connect();
    let accountId: string;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`memberships:${m.businessId}`]);
      for (const id of people) {
        if (await onMembership(client, m.businessId, id, today)) throw new HttpError(409, "already_member", "Someone in this sign-up already has a membership.");
      }
      // The generic wording is saved as a version the first time it is signed, so what was signed is kept.
      const waiverId =
        waiver.id ??
        (await client.query<{ id: string }>("INSERT INTO membership_waivers (business_id, body, is_default, created_by) VALUES ($1,$2,true,$3) RETURNING id", [m.businessId, waiver.body, m.userId])).rows[0]!.id;
      accountId = (
        await client.query<{ id: string }>(
          `INSERT INTO member_accounts (business_id, plan_id, client_id, period, price_cents, addon_cents, early_cancel_fee_cents, taxable, start_date, min_term_end,
             billing_anchor, waiver_id, signed_name_enc, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$11,$12,$13) RETURNING id`,
          [m.businessId, plan.id, b.clientId, plan.period, plan.price_cents, plan.addon_cents, plan.early_cancel_fee_cents, plan.taxable, start,
            minTermEnd(start, plan.min_term_months), waiverId, crypto.encrypt(b.signedName), m.userId],
        )
      ).rows[0]!.id;
      for (const id of people) {
        const code = await newCode(client, m.businessId);
        await client.query("INSERT INTO membership_members (business_id, account_id, client_id, code_lookup, code_enc) VALUES ($1,$2,$3,$4,$5)", [
          m.businessId, accountId, id, crypto.lookup(code), crypto.encrypt(code),
        ]);
      }
      if (plan.signup_fee_cents > 0) {
        await client.query("INSERT INTO membership_charges (business_id, account_id, kind, due_date, cents, taxable) VALUES ($1,$2,'signup',$3,$4,$5)", [
          m.businessId, accountId, start, plan.signup_fee_cents, plan.taxable,
        ]);
      }
      await catchUp(client, m.businessId, today, accountId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, {
      action: "membership.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: accountId, ip: req.ip,
      metadata: { planId: plan.id, people: people.length },
    });
    // The welcome email with the member's own link (best effort; staff can send it again from the membership).
    const emailed = await emailMember(db, crypto, m.businessId, accountId, "welcome", {}, publicUrl).catch(() => false);
    return reply.status(201).send({ id: accountId, emailed });
  });

  /** One membership: plan, where it stands, people and their visits this month, charges and recent check-ins. */
  app.get<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId", async (req) => {
    const m = await member(req, req.params.id, "report");
    const today = await businessToday(db, m.businessId);
    await requireAccount(m, req.params.accountId);
    await catchUp(db, m.businessId, today, req.params.accountId);
    const a = await requireAccount(m, req.params.accountId);
    const s = await settingsOf(m.businessId);
    const plan = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1", [a.plan_id])).rows[0]!;
    const status = await statusOf(db, a, today, s.member_grace_days);
    const people = (
      await db.query<{ id: string; client_id: string; name_enc: string; visits: number; payer: boolean }>(
        `SELECT mm.id, mm.client_id, c.name_enc, mm.client_id = $2 AS payer,
                (SELECT COUNT(*) FROM membership_checkins k WHERE k.member_id = mm.id AND to_char(k.visit_date, 'YYYY-MM') = $3)::int AS visits
           FROM membership_members mm JOIN clients c ON c.id = mm.client_id WHERE mm.account_id = $1 AND mm.removed_at IS NULL ORDER BY mm.added_at`,
        [a.id, a.client_id, monthOf(today)],
      )
    ).rows;
    const charges = (
      await db.query<{ id: string; kind: string; period_start: string | null; period_end: string | null; due_date: string; cents: number; status: string; receipt: number | null }>(
        `SELECT ch.id, ch.kind, ch.period_start::text, ch.period_end::text, ch.due_date::text, ch.cents, ch.status, s.receipt_number AS receipt
           FROM membership_charges ch LEFT JOIN sales s ON s.id = ch.sale_id WHERE ch.account_id = $1 ORDER BY ch.due_date DESC, ch.created_at DESC LIMIT 60`,
        [a.id],
      )
    ).rows;
    const checkins = (
      await db.query<{ visit_date: string; created_at: Date; name_enc: string; overridden: boolean }>(
        `SELECT k.visit_date::text, k.created_at, c.name_enc, k.overridden FROM membership_checkins k JOIN clients c ON c.id = k.client_id
          WHERE k.account_id = $1 ORDER BY k.created_at DESC LIMIT 20`,
        [a.id],
      )
    ).rows;
    const signed = (
      await db.query<{ signed_name_enc: string; signed_at: Date; payment: "manual" | "card"; card_label_enc: string | null; source: string; link: boolean; freeze_from: string | null; freeze_to: string | null }>(
        "SELECT signed_name_enc, signed_at, payment, card_label_enc, source, link_token_enc IS NOT NULL AS link, freeze_from::text, freeze_to::text FROM member_accounts WHERE id = $1",
        [a.id],
      )
    ).rows[0]!;
    const freezeRequests = (
      await db.query<{ id: string; from_date: string; until_date: string; reason_enc: string | null; created_at: Date }>(
        "SELECT id, from_date::text, until_date::text, reason_enc, created_at FROM membership_freeze_requests WHERE account_id = $1 AND status = 'pending' ORDER BY created_at",
        [a.id],
      )
    ).rows;
    const payer = people.find((p) => p.payer);
    await recordAudit(db, { action: "membership.read", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    const nextStart = periodStart(a.billing_anchor, a.period, a.periods_charged);
    return {
      id: a.id,
      clientId: a.client_id,
      name: payer ? crypto.decrypt(payer.name_enc) : "",
      plan: planOut(plan),
      price: { periodCents: periodCents({ priceCents: a.price_cents, family: a.family, addonCents: a.addon_cents }, people.length), period: a.period, taxable: a.taxable },
      status,
      statusLabel: MEMBER_STATUS_LABEL[status],
      today,
      graceDays: s.member_grace_days,
      startDate: a.start_date,
      minTermEnd: a.min_term_end,
      earlyCancelFeeCents: a.early_cancel_fee_cents,
      frozenOn: a.frozen_on,
      frozenUntil: a.frozen_until,
      cancelled: !!a.cancelled_at,
      endsOn: a.ends_on,
      paidThrough: paidThrough(a) >= a.start_date ? paidThrough(a) : null,
      nextBill: a.frozen_at || (a.ends_on && a.ends_on < nextStart) ? null : nextStart,
      canAddPeople: people.length < (plan.family === "none" ? 1 : plan.max_people) && !a.cancelled_at,
      people: people.map((p) => ({ id: p.id, clientId: p.client_id, name: crypto.decrypt(p.name_enc), payer: p.payer, visitsThisMonth: p.visits })),
      charges: charges.map((c) => ({ id: c.id, kind: c.kind, periodStart: c.period_start, periodEnd: c.period_end, dueDate: c.due_date, cents: c.cents, status: c.status, receipt: c.receipt })),
      checkins: checkins.map((k) => ({ date: k.visit_date, at: k.created_at.toISOString(), name: crypto.decrypt(k.name_enc), overridden: k.overridden })),
      signedName: crypto.decrypt(signed.signed_name_enc),
      signedAt: signed.signed_at.toISOString(),
      payment: signed.payment,
      card: signed.card_label_enc ? crypto.decrypt(signed.card_label_enc) : null,
      source: signed.source,
      hasLink: signed.link,
      freezeFrom: signed.freeze_from,
      freezeTo: signed.freeze_to,
      freezeRequests: freezeRequests.map((r) => ({ id: r.id, from: r.from_date, until: r.until_date, reason: r.reason_enc ? crypto.decrypt(r.reason_enc) : "", at: r.created_at.toISOString() })),
    };
  });

  /** The agreement and waiver this member signed, exactly as it read then, with their typed name. */
  app.get<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/waiver", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    const w = (
      await db.query<{ body: string; signed_name_enc: string; signed_at: Date }>(
        "SELECT w.body, a.signed_name_enc, a.signed_at FROM member_accounts a JOIN membership_waivers w ON w.id = a.waiver_id WHERE a.id = $1",
        [a.id],
      )
    ).rows[0]!;
    await recordAudit(db, { action: "membership.waiver_read", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return { body: w.body, signedName: crypto.decrypt(w.signed_name_enc), signedAt: w.signed_at.toISOString() };
  });

  /** Member cards: each person's name and check-in code, with the code as a QR code to print or show on a phone. */
  app.get<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/cards", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    const rows = (
      await db.query<{ id: string; name_enc: string; code_enc: string }>(
        "SELECT mm.id, c.name_enc, mm.code_enc FROM membership_members mm JOIN clients c ON c.id = mm.client_id WHERE mm.account_id = $1 AND mm.removed_at IS NULL ORDER BY mm.added_at",
        [a.id],
      )
    ).rows;
    const s = await settingsOf(m.businessId);
    const cards = await Promise.all(
      rows.map(async (r) => {
        const code = crypto.decrypt(r.code_enc);
        return { memberId: r.id, name: crypto.decrypt(r.name_enc), code, qrSvg: await QRCode.toString(code, { type: "svg", margin: 2 }) };
      }),
    );
    await recordAudit(db, { action: "membership.cards_read", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip, metadata: { count: cards.length } });
    return { business: s.display_name || s.name, cards };
  });

  /** Adds a person to a household or family membership. Extra-person prices apply from the next billing period. */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/people", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    const b = z.object({ clientId: z.uuid() }).parse(req.body);
    if (a.cancelled_at) throw new HttpError(409, "cancelled", "This membership was cancelled.");
    await requireSeenClient(m, b.clientId);
    const plan = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1", [a.plan_id])).rows[0]!;
    const today = await businessToday(db, m.businessId);
    const client = await db.connect();
    let memberId: string;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`memberships:${m.businessId}`]);
      const n = (await client.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM membership_members WHERE account_id = $1 AND removed_at IS NULL", [a.id])).rows[0]!.n;
      if (n >= (plan.family === "none" ? 1 : plan.max_people)) throw new HttpError(400, "invalid_input", plan.family === "none" ? "This plan covers one person." : `This plan covers up to ${plan.max_people} people.`);
      if (await onMembership(client, m.businessId, b.clientId, today)) throw new HttpError(409, "already_member", "That person already has a membership.");
      const code = await newCode(client, m.businessId);
      memberId = (
        await client.query<{ id: string }>("INSERT INTO membership_members (business_id, account_id, client_id, code_lookup, code_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id", [
          m.businessId, a.id, b.clientId, crypto.lookup(code), crypto.encrypt(code),
        ])
      ).rows[0]!.id;
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "membership.person_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip, metadata: { memberId } });
    return reply.status(201).send({ id: memberId });
  });

  /** Takes a person off a household membership (not the person who pays). Their check-in code stops working. */
  app.delete<{ Params: { id: string; accountId: string; memberId: string } }>("/api/businesses/:id/memberships/:accountId/people/:memberId", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    if (!z.uuid().safeParse(req.params.memberId).success) throw new HttpError(404, "not_found");
    const r = await db.query("UPDATE membership_members SET removed_at = now() WHERE id = $1 AND account_id = $2 AND client_id <> $3 AND removed_at IS NULL", [req.params.memberId, a.id, a.client_id]);
    if (!r.rowCount) throw new HttpError(400, "invalid_input", "The person who pays stays on the membership. To end it, cancel the membership.");
    await recordAudit(db, { action: "membership.person_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip, metadata: { memberId: req.params.memberId } });
    return { ok: true };
  });

  /** Freezes a membership: no billing and no check-in until it is unfrozen (or until the day chosen). */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/freeze", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    const b = z.object({ until: date.nullable().optional() }).parse(req.body ?? {});
    const today = await businessToday(db, m.businessId);
    if (a.ends_on && a.ends_on < today) throw new HttpError(409, "ended", "This membership has ended.");
    if (a.frozen_at) throw new HttpError(409, "frozen", "This membership is already frozen.");
    if (b.until && (b.until <= today || b.until > addDays(today, 366))) throw new HttpError(400, "invalid_input", "Choose an end date after today and within a year.");
    await db.query("UPDATE member_accounts SET frozen_at = now(), frozen_on = $2, frozen_until = $3 WHERE id = $1", [a.id, today, b.until ?? null]);
    await recordAudit(db, { action: "membership.freeze", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return { ok: true };
  });

  /** Ends a freeze today. Billing starts again from today, or after what was already paid for. */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/unfreeze", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    if (!a.frozen_at) throw new HttpError(409, "not_frozen", "This membership is not frozen.");
    const today = await businessToday(db, m.businessId);
    await db.query("UPDATE member_accounts SET frozen_until = $2 WHERE id = $1", [a.id, today]);
    await catchUp(db, m.businessId, today, a.id);
    await recordAudit(db, { action: "membership.unfreeze", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return { ok: true };
  });

  /**
   * Cancels a membership, today or at the end of the time already paid for. Before a minimum term is over,
   * the plan's early-cancel fee is added (staff can waive it, here or later).
   */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/cancel", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const a = await requireAccount(m, req.params.accountId);
    const b = z.object({ when: z.enum(["now", "period_end"]), waiveEarlyFee: z.boolean().default(false) }).parse(req.body);
    if (a.cancelled_at) throw new HttpError(409, "cancelled", "This membership was already cancelled.");
    const today = await businessToday(db, m.businessId);
    await catchUp(db, m.businessId, today, a.id);
    const fresh = await requireAccount(m, a.id);
    const { endsOn, early } = await cancelMembership(db, fresh, { when: b.when, waiveEarlyFee: b.waiveEarlyFee, actorUserId: m.userId, today });
    await recordAudit(db, {
      action: "membership.cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip,
      metadata: { when: b.when, earlyFee: early, waived: early && b.waiveEarlyFee },
    });
    return { ok: true, endsOn, earlyFeeCents: early && !b.waiveEarlyFee ? fresh.early_cancel_fee_cents : 0 };
  });

  /** Lets a charge go (recorded, never deleted). */
  app.post<{ Params: { id: string; chargeId: string } }>("/api/businesses/:id/membership-charges/:chargeId/waive", async (req) => {
    const m = await member(req, req.params.id, "sell");
    if (!z.uuid().safeParse(req.params.chargeId).success) throw new HttpError(404, "not_found");
    const ch = (await db.query<{ account_id: string }>("SELECT account_id FROM membership_charges WHERE id = $1 AND business_id = $2", [req.params.chargeId, m.businessId])).rows[0];
    if (!ch) throw new HttpError(404, "not_found");
    await requireAccount(m, ch.account_id);
    const r = await db.query("UPDATE membership_charges SET status = 'waived', closed_by = $2, closed_at = now() WHERE id = $1 AND status = 'due'", [req.params.chargeId, m.userId]);
    if (!r.rowCount) throw new HttpError(409, "not_due", "That charge is not due.");
    await recordAudit(db, { action: "membership.charge_waive", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership_charge", resourceId: req.params.chargeId, ip: req.ip });
    return { ok: true };
  });

  /** A client's membership, for checkout (the member discount and dues to add) and the client page. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/membership", async (req) => {
    const m = await member(req, req.params.id, "report");
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    await requireSeenClient(m, req.params.clientId).catch(() => {
      throw new HttpError(404, "not_found");
    });
    const today = await businessToday(db, m.businessId);
    const acc = (
      await db.query<{ id: string }>(
        `SELECT a.id FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id
          WHERE mm.client_id = $1 AND mm.business_id = $2 AND mm.removed_at IS NULL AND (a.ends_on IS NULL OR a.ends_on >= $3)
          ORDER BY a.created_at DESC LIMIT 1`,
        [req.params.clientId, m.businessId, today],
      )
    ).rows[0];
    // Charges still owed by this client as the payer (also on an ended membership).
    if (acc) await catchUp(db, m.businessId, today, acc.id);
    const dues = (
      await db.query<{ id: string; account_id: string; kind: string; period_start: string | null; due_date: string; cents: number; taxable: boolean; plan: string }>(
        `SELECT ch.id, ch.account_id, ch.kind, ch.period_start::text, ch.due_date::text, ch.cents, ch.taxable, p.name AS plan
           FROM membership_charges ch JOIN member_accounts a ON a.id = ch.account_id JOIN membership_plans p ON p.id = a.plan_id
          WHERE a.client_id = $1 AND a.business_id = $2 AND ch.status = 'due' ORDER BY ch.due_date`,
        [req.params.clientId, m.businessId],
      )
    ).rows;
    let membership = null;
    if (acc) {
      const a = (await db.query<AccountRow & { plan_name: string; discount_percent: number }>(
        `SELECT ${ACCOUNT_COLS}, p.name AS plan_name, p.discount_percent FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id WHERE a.id = $1`,
        [acc.id],
      )).rows[0]!;
      const s = await settingsOf(m.businessId);
      const status = await statusOf(db, a, today, s.member_grace_days);
      membership = {
        id: a.id, planName: a.plan_name, status, statusLabel: MEMBER_STATUS_LABEL[status], payer: a.client_id === req.params.clientId,
        discountPercent: getsDiscount(status) ? a.discount_percent : 0,
      };
    }
    await recordAudit(db, { action: "membership.client_read", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return {
      membership,
      dues: dues.map((d) => ({ id: d.id, accountId: d.account_id, kind: d.kind, periodStart: d.period_start, dueDate: d.due_date, cents: d.cents, taxable: d.taxable, plan: d.plan })),
    };
  });

  // ---- Check-in --------------------------------------------------------------------------
  type Found = { memberId: string; accountId: string; clientId: string; name: string; planName: string };

  /** Members whose names match what was typed (for check-in by name). */
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>("/api/businesses/:id/check-in/search", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const q = (req.query.q ?? "").trim().toLowerCase();
    if (q.length < 2) return { members: [] };
    const today = await businessToday(db, m.businessId);
    const rows = (
      await db.query<{ id: string; account_id: string; client_id: string; name_enc: string; plan_name: string }>(
        `SELECT mm.id, mm.account_id, mm.client_id, c.name_enc, p.name AS plan_name
           FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id JOIN membership_plans p ON p.id = a.plan_id
           JOIN clients c ON c.id = mm.client_id JOIN businesses b ON b.id = mm.business_id
          WHERE mm.business_id = $1 AND mm.removed_at IS NULL AND (a.ends_on IS NULL OR a.ends_on >= $3) AND ${seesSql(2)}`,
        [m.businessId, m.userId, today],
      )
    ).rows;
    const found: Found[] = rows
      .map((r) => ({ memberId: r.id, accountId: r.account_id, clientId: r.client_id, name: crypto.decrypt(r.name_enc), planName: r.plan_name }))
      .filter((r) => r.name.toLowerCase().includes(q))
      .sort((x, y) => x.name.localeCompare(y.name))
      .slice(0, 20);
    await recordAudit(db, { action: "membership.checkin_search", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { count: found.length } });
    return { members: found };
  });

  /**
   * Checks a member in by their code (scanned or typed) or by the member chosen from a name search.
   * Refused while frozen, ended, too far past due or out of visits this month, unless staff chooses to
   * let them in anyway (recorded as such).
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/check-in", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const b = z.object({ code: z.string().max(60).optional(), memberId: z.uuid().optional(), override: z.boolean().default(false) }).parse(req.body);
    const today = await businessToday(db, m.businessId);
    let row: { id: string; account_id: string; client_id: string } | undefined;
    if (b.code) {
      const code = normalizeMemberCode(b.code);
      if (!code) throw new HttpError(400, "invalid_input", "That is not a member code. Try again, or search by name.");
      row = (await db.query("SELECT id, account_id, client_id FROM membership_members WHERE business_id = $1 AND code_lookup = ANY($2) AND removed_at IS NULL", [m.businessId, crypto.lookups(code)])).rows[0];
    } else if (b.memberId) {
      row = (await db.query("SELECT id, account_id, client_id FROM membership_members WHERE business_id = $1 AND id = $2 AND removed_at IS NULL", [m.businessId, b.memberId])).rows[0];
    } else throw new HttpError(400, "invalid_input", "Scan the member's code or search their name.");
    if (!row) throw new HttpError(404, "not_found", "No member has that code.");
    await catchUp(db, m.businessId, today, row.account_id);
    const a = await requireAccount(m, row.account_id).catch(() => {
      throw new HttpError(404, "not_found", "No member has that code.");
    });
    const plan = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1", [a.plan_id])).rows[0]!;
    const s = await settingsOf(m.businessId);
    const status = await statusOf(db, a, today, s.member_grace_days);
    const name = crypto.decrypt((await db.query<{ name_enc: string }>("SELECT name_enc FROM clients WHERE id = $1", [row.client_id])).rows[0]!.name_enc);
    const visits = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1 AND to_char(visit_date, 'YYYY-MM') = $2", [row.id, monthOf(today)])).rows[0]!.n;
    const allowed = plan.access === "visits" ? plan.visits_per_month! : null;
    const reason =
      !mayEnter(status)
        ? status === "frozen"
          ? "This membership is frozen."
          : status === "ended"
            ? "This membership has ended."
            : status === "not_started"
              ? "This membership has not started yet."
              : `A payment is more than ${s.member_grace_days} day${s.member_grace_days === 1 ? "" : "s"} late. Take the payment to let them in.`
        : allowed !== null && visits >= allowed
          ? `All ${allowed} visits this month are used.`
          : null;
    const base = {
      memberId: row.id, accountId: a.id, clientId: row.client_id, name, planName: plan.name, status, statusLabel: MEMBER_STATUS_LABEL[status],
      visitsAllowed: allowed,
    };
    if (reason && !b.override) {
      await recordAudit(db, { action: "membership.checkin", outcome: "denied", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip, metadata: { memberId: row.id } });
      return { ...base, checkedIn: false, reason, visitsThisMonth: visits };
    }
    await db.query("INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date, overridden, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
      m.businessId, a.id, row.id, row.client_id, today, !!reason, m.userId,
    ]);
    await recordAudit(db, {
      action: "membership.checkin", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip,
      metadata: { memberId: row.id, overridden: !!reason },
    });
    return { ...base, checkedIn: true, reason: null, overridden: !!reason, pastDue: status === "past_due", visitsThisMonth: visits + 1 };
  });
}
