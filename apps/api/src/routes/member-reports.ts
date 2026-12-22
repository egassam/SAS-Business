import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AT_RISK_DAY_CHOICES,
  addDays,
  busyGrid,
  classDates,
  daysBetween,
  lastMonths,
  mayEnter,
  memberStatus,
  monthEnd,
  percentOf,
  utcToZoned,
  type MemberStatus,
  type Weekday,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { businessToday, catchUp } from "./memberships.js";

/**
 * Member reports for gyms and studios: members and dues by month, busy hours, class attendance and
 * members who haven't come in for a while. Owner, admins and managers only. Every report read is
 * audited (ids and counts only). The web page builds each report's spreadsheet (CSV) from these
 * answers and tells the server when one is downloaded, so that is audited too.
 */

/**
 * Everyone who may come in now, with the days since their last visit (or since they joined, when they've never come in).
 * With `viewerId`, only those the viewer may see by the client privacy rules. Call catchUp first.
 */
export async function membersAway(db: Pick<Db, "query">, businessId: string, today: string, graceDays: number, viewerId?: string) {
  const rows = (
    await db.query<{ account_id: string; client_id: string; name_enc: string; plan_name: string; start_date: string; added: string; ends_on: string | null; frozen: boolean; oldest_due: string | null; last_visit: string | null }>(
      `SELECT a.id AS account_id, mm.client_id, c.name_enc, p.name AS plan_name, a.start_date::text, (mm.added_at AT TIME ZONE b.timezone)::date::text AS added,
              a.ends_on::text, a.frozen_at IS NOT NULL AS frozen,
              (SELECT MIN(due_date)::text FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due' AND ch.kind IN ('period','signup')) AS oldest_due,
              (SELECT MAX(k.visit_date)::text FROM membership_checkins k LEFT JOIN class_bookings cb ON cb.id = k.class_booking_id
                WHERE k.member_id = mm.id AND (k.class_booking_id IS NULL OR cb.status = 'attended')) AS last_visit
         FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id JOIN membership_plans p ON p.id = a.plan_id
         JOIN clients c ON c.id = mm.client_id JOIN businesses b ON b.id = a.business_id
        WHERE a.business_id = $1 AND mm.removed_at IS NULL AND c.archived_at IS NULL${viewerId ? ` AND (NOT b.hipaa OR ${visibleSql("c", 2)})` : ""}`,
      viewerId ? [businessId, viewerId] : [businessId],
    )
  ).rows;
  return rows.flatMap((r) => {
    const st = memberStatus({ startDate: r.start_date, frozen: r.frozen, endsOn: r.ends_on, oldestUnpaid: r.oldest_due, today, graceDays });
    if (!mayEnter(st)) return [];
    const since = r.last_visit ?? (r.added > r.start_date ? r.added : r.start_date);
    return [{ accountId: r.account_id, clientId: r.client_id, nameEnc: r.name_enc, planName: r.plan_name, lastVisit: r.last_visit, daysAway: daysBetween(since, today), pastDue: st === "past_due" }];
  });
}

const REPORT_ROLES = new Set(["owner", "admin", "manager"]);
const REPORTS = ["members", "busy", "classes", "at_risk"] as const;
const PERIOD_DAYS = [30, 90, 180, 365] as const;

const periodQuery = z.object({ days: z.coerce.number().int().refine((d) => (PERIOD_DAYS as readonly number[]).includes(d)).default(90) });

export async function registerMemberReports(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto }) {
  const { db, crypto } = deps;

  async function viewer(req: FastifyRequest, businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!REPORT_ROLES.has(m.role)) throw new HttpError(403, "forbidden", "Member reports are for the owner, admins and managers.");
    return m;
  }

  const settings = async (businessId: string) =>
    (
      await db.query<{ timezone: string; member_grace_days: number; at_risk_days: number; hipaa: boolean }>(
        "SELECT timezone, member_grace_days, at_risk_days, hipaa FROM businesses WHERE id = $1",
        [businessId],
      )
    ).rows[0]!;

  const audit = (m: { userId: string; businessId: string }, req: FastifyRequest, report: string, metadata: Record<string, string | number> = {}) =>
    recordAudit(db, { action: "member_report.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { report, ...metadata } });

  /** Members gained and lost, dues collected and failed card payments for each of the last 12 months, and where every membership stands now. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/member-reports/members", async (req) => {
    const m = await viewer(req, req.params.id);
    const s = await settings(m.businessId);
    const today = await businessToday(db, m.businessId);
    await catchUp(db, m.businessId, today);
    const months = lastMonths(today, 12);
    const from = months[0]!;
    const accounts = (
      await db.query<{ start_date: string; ends_on: string | null; cancelled: boolean; frozen: boolean; oldest_due: string | null; due_cents: number }>(
        `SELECT a.start_date::text, a.ends_on::text, a.cancelled_at IS NOT NULL AS cancelled, a.frozen_at IS NOT NULL AS frozen,
                (SELECT MIN(due_date)::text FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due' AND ch.kind IN ('period','signup')) AS oldest_due,
                COALESCE((SELECT SUM(cents) FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due'), 0)::int AS due_cents
           FROM member_accounts a WHERE a.business_id = $1`,
        [m.businessId],
      )
    ).rows;
    const dues = (
      await db.query<{ month: string; cents: number }>(
        `SELECT to_char(date_trunc('month', closed_at AT TIME ZONE $3), 'YYYY-MM-DD') AS month, SUM(cents)::int AS cents
           FROM membership_charges WHERE business_id = $1 AND status = 'paid' AND kind = 'period' AND closed_at IS NOT NULL
            AND (closed_at AT TIME ZONE $3)::date >= $2::date GROUP BY 1`,
        [m.businessId, from, s.timezone],
      )
    ).rows;
    const failed = (
      await db.query<{ month: string; n: number; cents: number }>(
        `SELECT to_char(date_trunc('month', created_at AT TIME ZONE $3), 'YYYY-MM-DD') AS month, COUNT(*)::int AS n, SUM(amount_cents)::int AS cents
           FROM membership_payments WHERE business_id = $1 AND status = 'failed' AND account_id IS NOT NULL
            AND (created_at AT TIME ZONE $3)::date >= $2::date GROUP BY 1`,
        [m.businessId, from, s.timezone],
      )
    ).rows;
    const byMonth = months.map((month) => {
      const end = monthEnd(month);
      const lastDay = end < today ? end : today;
      return {
        month,
        gained: accounts.filter((a) => a.start_date >= month && a.start_date <= end).length,
        lost: accounts.filter((a) => a.cancelled && a.ends_on && a.ends_on >= month && a.ends_on <= end).length,
        // Members at the end of the month (or today, for this month): started, not yet ended.
        members: accounts.filter((a) => a.start_date <= lastDay && (!a.ends_on || a.ends_on >= lastDay)).length,
        duesCents: dues.find((d) => d.month === month)?.cents ?? 0,
        failedPayments: failed.find((f) => f.month === month)?.n ?? 0,
        failedCents: failed.find((f) => f.month === month)?.cents ?? 0,
      };
    });
    const now: Record<MemberStatus, number> = { active: 0, past_due: 0, stopped: 0, frozen: 0, ended: 0, not_started: 0 };
    let owedCents = 0;
    for (const a of accounts) {
      const st = memberStatus({ startDate: a.start_date, frozen: a.frozen, endsOn: a.ends_on, oldestUnpaid: a.oldest_due, today, graceDays: s.member_grace_days });
      now[st]++;
      if (st !== "ended") owedCents += a.due_cents;
    }
    await audit(m, req, "members");
    return { today, months: byMonth, now, owedCents };
  });

  /** When members come in: check-ins by weekday and hour over the last 30 to 365 days (class check-ins count at the class's start). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/member-reports/busy", async (req) => {
    const m = await viewer(req, req.params.id);
    const { days } = periodQuery.parse(req.query);
    const s = await settings(m.businessId);
    const today = await businessToday(db, m.businessId);
    const from = addDays(today, -(days - 1));
    const rows = (
      await db.query<{ visit_date: string; created_at: Date; class_minute: number | null }>(
        `SELECT k.visit_date::text, k.created_at, CASE WHEN cb.id IS NULL THEN NULL ELSE COALESCE(cs.start_minute, gc.start_minute) END AS class_minute
           FROM membership_checkins k
           LEFT JOIN class_bookings cb ON cb.id = k.class_booking_id
           LEFT JOIN class_sessions cs ON cs.id = cb.session_id
           LEFT JOIN gym_classes gc ON gc.id = cs.class_id
          WHERE k.business_id = $1 AND k.visit_date BETWEEN $2::date AND $3::date AND (k.class_booking_id IS NULL OR cb.status = 'attended')`,
        [m.businessId, from, today],
      )
    ).rows;
    const visits = rows.map((r) => {
      const weekday = new Date(`${r.visit_date}T00:00:00Z`).getUTCDay();
      const hour = r.class_minute !== null ? Math.floor(r.class_minute / 60) : Math.floor(utcToZoned(r.created_at.getTime(), s.timezone).minute / 60);
      return { weekday, hour };
    });
    await audit(m, req, "busy", { days });
    return { from, to: today, days, total: visits.length, grid: busyGrid(visits) };
  });

  /** Class attendance by class and by instructor: classes held, people, fill rate, no-shows, late cancels and waitlists. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/member-reports/classes", async (req) => {
    const m = await viewer(req, req.params.id);
    const { days } = periodQuery.parse(req.query);
    const s = await settings(m.businessId);
    const now = utcToZoned(Date.now(), s.timezone);
    const today = now.date;
    const from = addDays(today, -(days - 1));
    const classes = (
      await db.query<{ id: string; name: string; instructor_user_id: string; weekdays: number[]; start_minute: number; duration_minutes: number; capacity: number; starts_on: string; ends_on: string | null }>(
        "SELECT id, name, instructor_user_id, weekdays, start_minute, duration_minutes, capacity, starts_on, ends_on FROM gym_classes WHERE business_id = $1 ORDER BY name",
        [m.businessId],
      )
    ).rows;
    const sessions = (
      await db.query<{ class_id: string; class_date: string; instructor_user_id: string | null; start_minute: number | null; cancelled: boolean; attended: number; no_show: number; late: number; booked: number; waiting: number }>(
        `SELECT s.class_id, s.class_date, s.instructor_user_id, s.start_minute, s.cancelled_at IS NOT NULL AS cancelled,
                COUNT(*) FILTER (WHERE b.status = 'attended')::int AS attended,
                COUNT(*) FILTER (WHERE b.status = 'no_show')::int AS no_show,
                COUNT(*) FILTER (WHERE b.status = 'late_cancel')::int AS late,
                COUNT(*) FILTER (WHERE b.status = 'booked')::int AS booked,
                COUNT(*) FILTER (WHERE b.status = 'waitlist')::int AS waiting
           FROM class_sessions s LEFT JOIN class_bookings b ON b.session_id = s.id
          WHERE s.business_id = $1 AND s.class_date BETWEEN $2 AND $3 GROUP BY s.id`,
        [m.businessId, from, today],
      )
    ).rows;
    const users = (
      await db.query<{ id: string; name_enc: string }>("SELECT u.id, u.name_enc FROM memberships ms JOIN users u ON u.id = ms.user_id WHERE ms.business_id = $1", [m.businessId])
    ).rows;
    const nameOf = new Map(users.map((u) => [u.id, crypto.decrypt(u.name_enc)]));

    // "unmarked": booked but never checked in or marked a no-show; they held a spot, so they count toward the fill rate.
    type Tally = { held: number; spots: number; attended: number; noShows: number; lateCancels: number; waitlisted: number; unmarked: number };
    const empty = (): Tally => ({ held: 0, spots: 0, attended: 0, noShows: 0, lateCancels: 0, waitlisted: 0, unmarked: 0 });
    const byClass = new Map<string, Tally>();
    const byInstructor = new Map<string, Tally>();
    for (const c of classes) {
      for (const date of classDates({ weekdays: c.weekdays as Weekday[], startMinute: c.start_minute, durationMinutes: c.duration_minutes, startsOn: c.starts_on, endsOn: c.ends_on }, from, today)) {
        const se = sessions.find((x) => x.class_id === c.id && x.class_date === date);
        const start = se?.start_minute ?? c.start_minute;
        // Only classes that have started count; a gym-cancelled date was not held.
        if (date === today && start > now.minute) continue;
        if (se?.cancelled) continue;
        const instructor = se?.instructor_user_id ?? c.instructor_user_id;
        const t: Tally = { held: 1, spots: c.capacity, attended: se?.attended ?? 0, noShows: se?.no_show ?? 0, lateCancels: se?.late ?? 0, waitlisted: se?.waiting ?? 0, unmarked: se?.booked ?? 0 };
        for (const [map, key] of [[byClass, c.id], [byInstructor, instructor]] as const) {
          const into = map.get(key) ?? empty();
          for (const k of Object.keys(t) as Array<keyof Tally>) into[k] += t[k];
          map.set(key, into);
        }
      }
    }
    const shape = (t: Tally) => ({
      held: t.held,
      attended: t.attended,
      averagePerClass: t.held ? Math.round((t.attended / t.held) * 10) / 10 : 0,
      fillPercent: percentOf(t.attended + t.noShows + t.unmarked, t.spots),
      noShows: t.noShows,
      noShowPercent: percentOf(t.noShows, t.attended + t.noShows),
      lateCancels: t.lateCancels,
      waitlisted: t.waitlisted,
    });
    const out = {
      from,
      to: today,
      days,
      classes: classes.filter((c) => byClass.has(c.id)).map((c) => ({ id: c.id, name: c.name, ...shape(byClass.get(c.id)!) })),
      instructors: [...byInstructor.entries()].map(([id, t]) => ({ id, name: nameOf.get(id) ?? "Former team member", ...shape(t) })).sort((a, b) => a.name.localeCompare(b.name)),
    };
    await audit(m, req, "classes", { days });
    return out;
  });

  /** Members who may come in but haven't for a while (the owner's number of days), longest first. Names follow the client privacy rules. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/member-reports/at-risk", async (req) => {
    const m = await viewer(req, req.params.id);
    const s = await settings(m.businessId);
    const q = z.object({ days: z.coerce.number().int().refine((d) => (AT_RISK_DAY_CHOICES as readonly number[]).includes(d)).optional() }).parse(req.query);
    const days = q.days ?? s.at_risk_days;
    const today = await businessToday(db, m.businessId);
    await catchUp(db, m.businessId, today);
    const out = (await membersAway(db, m.businessId, today, s.member_grace_days, m.userId))
      .filter((r) => r.daysAway >= days)
      .map(({ nameEnc, ...r }) => ({ ...r, name: crypto.decrypt(nameEnc) }));
    out.sort((a, b) => b.daysAway - a.daysAway || a.name.localeCompare(b.name));
    await audit(m, req, "at_risk", { days, count: out.length });
    return { today, days, savedDays: s.at_risk_days, choices: AT_RISK_DAY_CHOICES, members: out };
  });

  /** The owner saves the usual number of days for "haven't come in for a while". */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/member-reports/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { atRiskDays } = z.object({ atRiskDays: z.number().int().refine((d) => (AT_RISK_DAY_CHOICES as readonly number[]).includes(d)) }).parse(req.body);
    await db.query("UPDATE businesses SET at_risk_days = $2 WHERE id = $1", [m.businessId, atRiskDays]);
    await recordAudit(db, { action: "member_report.settings", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { atRiskDays } });
    return { atRiskDays };
  });

  /** The page downloaded a report as a spreadsheet: recorded in the activity log (which report and how many rows, nothing else). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/member-reports/exported", async (req) => {
    const m = await viewer(req, req.params.id);
    const { report, rows } = z.object({ report: z.enum(REPORTS), rows: z.number().int().min(0).max(100000) }).parse(req.body);
    await recordAudit(db, { action: "member_report.export", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { report, rows } });
    return { ok: true };
  });
}
