import type { FastifyInstance } from "fastify";
import { emailClientAboutVisit, firstVisitDate } from "../visit-emails.js";
import { hasWorkoutsSql, seesWorkoutsSql } from "../fitness.js";
import { videoBlocks, type VideoBlock } from "../video-times.js";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  MONTHLY_INTERVALS,
  WEEKLY_INTERVALS,
  can,
  canImport,
  describeSchedule,
  conflictDates,
  findConflicts,
  formatMinute,
  fromDay,
  lastDay,
  outsideHours,
  overlapsBusy,
  type HoursRange,
  occurrenceDays,
  toDay,
  validateSchedule,
  type Recurrence,
  type Schedule,
  utcToZoned,
  healthHistoryDue,
  SPECIALTY_IDS,
  looksLikeBeauty, looksLikeLesson, looksLikePatchTest, patchTestStatus, type PatchTestStatus,
  looksLikeTraining,
  SERVICE_PLACES, type ServicePlace } from "@sas/core";
import { billsInsurance } from "../claim-start.js";
import { recordAudit } from "../audit.js";
import { registerBooking } from "./booking.js";
import { keepDeposit, moveDeposit, refundDeposit } from "../deposits.js";
import { requireAgreement } from "../hipaa-agreement.js";
import { addressesOn, addressesOnSql, mainAddress, requireAddress, servicePlace } from "../addresses.js";
import { beautyOn, isBeautySql, patchTestOf } from "../beauty.js";
import { isLessonSql, lessonsOn, moveMakeup, paidLessonSql } from "../lessons.js";
import { markMissed, unmarkMissed, visitPrice } from "../visit-outcomes.js";
import type { StripeApi } from "../stripe.js";
import type { NotifyOpening } from "./waitlist.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { fullSql, canSeeClient, grantProvider, requireClient, visibleClientIds, visibleSql } from "../client-access.js";
import { assignRoom } from "../rooms.js";
import { classBlocks, dayBefore } from "../class-times.js";
import { owesFee } from "../owed-fees.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const uuid = z.uuid();

const recurrenceSchema = z.object({
  freq: z.enum(["daily", "weekly", "monthly"]),
  interval: z.number().int().refine((n) => (WEEKLY_INTERVALS as readonly number[]).includes(n) || (MONTHLY_INTERVALS as readonly number[]).includes(n)),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  monthlyBy: z.enum(["dayOfMonth", "weekdayOfMonth"]).optional(),
  end: z.discriminatedUnion("type", [
    z.object({ type: z.literal("never") }),
    z.object({ type: z.literal("until"), date }),
    z.object({ type: z.literal("count"), count: z.number().int() }),
  ]),
});

export interface AppointmentRow {
  id: string;
  staff_user_id: string;
  client_id: string;
  service_id: string | null;
  start_date: string;
  start_minute: number;
  duration_minutes: number;
  recurrence: Recurrence | null;
  skip_dates: string[];
  room_id?: string | null;
  /** Where the job is. */
  address_id?: string | null;
  /** Where the visit happens, as it was booked. */
  place?: ServicePlace;
}

export function toSchedule(r: AppointmentRow): Schedule {
  return { startDate: r.start_date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, recurrence: r.recurrence, skipDates: r.skip_dates };
}

export function checkSchedule(s: Schedule): void {
  const problem = validateSchedule(s);
  if (problem) throw new HttpError(400, "invalid_input", problem);
}

interface ConflictReport {
  date: string;
  time: string;
  with: "staff" | "client";
  appointmentId: string;
}

/** The staff member's and client's appointments that could still meet the candidate (ones that ended before it starts never can). */
async function possibleClashes(
  client: PoolClient, businessId: string, staffUserId: string, clientId: string, candidate: Schedule, excludeId?: string, opts: BookingOpts = {},
): Promise<AppointmentRow[]> {
  // An organization (a team or company, owner 2026-12-17) may be booked several times at once by staff, each with a
  // different staff member; online booking keeps the usual rule. A staff member is never double-booked.
  const orgOverlap = !opts.online && (await client.query("SELECT 1 FROM clients WHERE id = $1 AND multi_booking", [clientId])).rowCount! > 0;
  const { rows } = await client.query<AppointmentRow>(
    `SELECT id, staff_user_id, client_id, service_id, start_date, start_minute, duration_minutes, recurrence, skip_dates
       FROM appointments
      WHERE business_id = $1 AND cancelled_at IS NULL AND (staff_user_id = $2 OR (client_id = $3 AND NOT $6::boolean))
        AND ($4::uuid IS NULL OR id <> $4)
        AND ${mayOccurOnOrAfter("", 5)}`,
    // Appointments that ended before the new one starts can never collide with it.
    [businessId, staffUserId, clientId, excludeId ?? null, fromDay(toDay(candidate.startDate) - 1), orgOverlap],
  );
  return rows;
}

/** online: the client booking or moving a visit themselves (an organization's overlap is for staff bookings only). */
export interface BookingOpts {
  online?: boolean;
}

/**
 * For a repeating booking that would double-book: every date that clashes, so
 * the person can skip just those and book the rest. Not possible when it clashes
 * with another never-ending series (that clash repeats forever), or when there
 * are too many dates to skip.
 */
export interface SkipPlan {
  possible: boolean;
  dates: string[];
  /** Never-ending series it keeps clashing with: the first date, and whose calendar. */
  forever: Array<{ date: string; with: "staff" | "client" }>;
  tooMany: boolean;
}
export const MAX_SKIP_DATES = 1000;

export async function skipPlan(client: PoolClient, businessId: string, staffUserId: string, clientId: string, candidate: Schedule, excludeId?: string, opts: BookingOpts = {}): Promise<SkipPlan> {
  const rows = await possibleClashes(client, businessId, staffUserId, clientId, candidate, excludeId, opts);
  const dates = new Set<string>();
  const forever: SkipPlan["forever"] = [];
  let tooMany = false;
  for (const row of rows) {
    const r = conflictDates(candidate, toSchedule(row), MAX_SKIP_DATES);
    if (r.forever) forever.push({ date: r.dates[0]!, with: row.staff_user_id === staffUserId ? "staff" : "client" });
    else r.dates.forEach((d) => dates.add(d));
    tooMany ||= r.tooMany;
  }
  const all = [...dates].sort();
  tooMany ||= all.length + (candidate.skipDates?.length ?? 0) > MAX_SKIP_DATES;
  return { possible: !forever.length && !tooMany && all.length > 0, dates: all, forever: forever.sort((a, b) => a.date.localeCompare(b.date)), tooMany };
}

/** The double-booking error; for a repeating booking it also says which dates could be skipped. */
async function conflictErrorWithPlan(
  c: PoolClient, businessId: string, staffUserId: string, clientId: string, schedule: Schedule, conflicts: ConflictReport[], excludeId?: string, opts: BookingOpts = {},
) {
  const err = conflictError(conflicts) as ReturnType<typeof conflictError> & { skip?: SkipPlan };
  if (schedule.recurrence) err.skip = await skipPlan(c, businessId, staffUserId, clientId, schedule, excludeId, opts);
  return err;
}

/**
 * Locks the staff member's and client's calendars for this transaction, then
 * checks the candidate against every active appointment and series they have,
 * across all future dates. Two people booking the same slot at the same time
 * cannot both succeed: the second waits for the first and then sees it.
 */
export async function conflictsFor(
  client: PoolClient,
  businessId: string,
  staffUserId: string,
  clientId: string,
  candidate: Schedule,
  excludeId?: string,
  opts: BookingOpts = {},
): Promise<ConflictReport[]> {
  for (const key of [`staff:${staffUserId}`, `client:${clientId}`].sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
  }
  const rows = await possibleClashes(client, businessId, staffUserId, clientId, candidate, excludeId, opts);
  const reports: ConflictReport[] = [];
  for (const row of rows) {
    for (const c of findConflicts(candidate, toSchedule(row), 3)) {
      reports.push({
        date: c.date,
        time: formatMinute(candidate.startMinute),
        with: row.staff_user_id === staffUserId ? "staff" : "client",
        appointmentId: row.id,
      });
    }
  }
  // Group classes the staff member teaches (owner, 2026-12-11: an instructor is never double-booked).
  for (const blk of await classBlocks(client, businessId, dayBefore(candidate.startDate), { staffUserId })) {
    for (const c of findConflicts(candidate, blk.schedule, 3)) {
      reports.push({ date: c.date, time: formatMinute(candidate.startMinute), with: "staff", appointmentId: blk.id });
    }
  }
  return reports.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
}

export function conflictError(conflicts: ConflictReport[]): HttpError & { conflicts: ConflictReport[] } {
  const first = conflicts[0]!;
  const who = first.with === "staff" ? "This staff member is already booked" : "This client already has an appointment";
  const err = new HttpError(409, "conflict", `${who} at that time on ${first.date}. Choose another time.`) as HttpError & { conflicts: ConflictReport[] };
  err.conflicts = conflicts;
  return err;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Working hours and time off. Returns a refusal unless the person chose to book
 * anyway (allowed for anyone who can book, and recorded in the audit log).
 */
export async function availabilityProblem(c: PoolClient, businessId: string, staffUserId: string, schedule: Schedule): Promise<HttpError | null> {
  const hours = (
    await c.query<{ weekday: number; start_minute: number; end_minute: number }>(
      "SELECT weekday, start_minute, end_minute FROM staff_hours WHERE business_id = $1 AND user_id = $2",
      [businessId, staffUserId],
    )
  ).rows.map((h): HoursRange => ({ weekday: h.weekday as HoursRange["weekday"], startMinute: h.start_minute, endMinute: h.end_minute }));
  const day = outsideHours(schedule, hours);
  if (day !== null) {
    const ranges = hours.filter((h) => h.weekday === day).map((h) => `${formatMinute(h.startMinute)} – ${formatMinute(h.endMinute)}`);
    const when = ranges.length ? `works ${ranges.join(" and ")} on ${DAY_NAMES[day]}s` : `does not work on ${DAY_NAMES[day]}s`;
    return new HttpError(409, "outside_hours", `This staff member ${when}.`);
  }
  if (!schedule.recurrence) {
    const off = await c.query<{ start_date: string; end_date: string }>(
      "SELECT start_date, end_date FROM staff_time_off WHERE business_id = $1 AND user_id = $2 AND start_date <= $3 AND end_date >= $3 LIMIT 1",
      [businessId, staffUserId, schedule.startDate],
    );
    if (off.rows[0]) return new HttpError(409, "time_off", `This staff member is off from ${off.rows[0].start_date} to ${off.rows[0].end_date}.`);
  }
  // Busy times from the person's own calendar (calendar sync): staff are warned and may book anyway.
  const busyDate = await busyOverlap(c, businessId, staffUserId, schedule);
  if (busyDate) return new HttpError(409, "busy_personal", `This overlaps a busy time on this person's own calendar on ${busyDate}.`);
  const videoDate = await videoOverlap(c, businessId, staffUserId, schedule);
  if (videoDate) return new HttpError(409, "busy_personal", `This overlaps the time this person set aside to answer videos on ${videoDate}.`);
  return null;
}

/** The first date a visit (or series) overlaps time set aside for videos, or null. Those repeat weekly, so a year ahead is enough. */
async function videoOverlap(c: Pick<PoolClient, "query">, businessId: string, staffUserId: string, schedule: Schedule): Promise<string | null> {
  const first = toDay(schedule.startDate);
  const last = Math.min(lastDay(schedule) ?? Infinity, first + 366);
  const blocks = await videoBlocks(c, businessId, fromDay(first), fromDay(last + 1), staffUserId);
  if (!blocks.length) return null;
  const on = new Map<string, VideoBlock[]>();
  for (const b of blocks) on.set(b.date, [...(on.get(b.date) ?? []), b]);
  for (const d of occurrenceDays(schedule, first, last + 1)) {
    // A visit can run past midnight into the next day's.
    if (overlapsBusy({ date: fromDay(d), startMinute: schedule.startMinute, durationMinutes: schedule.durationMinutes }, [...(on.get(fromDay(d)) ?? []), ...(on.get(fromDay(d + 1)) ?? [])])) return fromDay(d);
  }
  return null;
}

/** The first date a visit (or series) overlaps a busy time from the person's own calendar, or null. */
export async function busyOverlap(c: Pick<PoolClient, "query">, businessId: string, staffUserId: string, schedule: Schedule): Promise<string | null> {
  const first = toDay(schedule.startDate);
  const last = lastDay(schedule);
  const rows = (
    await c.query<{ start_date: string; start_minute: number; duration_minutes: number }>(
      "SELECT start_date, start_minute, duration_minutes FROM calendar_busy WHERE business_id = $1 AND user_id = $2 AND start_date >= $3" + (last !== null ? " AND start_date <= $4" : "") + " ORDER BY start_date",
      last !== null ? [businessId, staffUserId, fromDay(first - 1), fromDay(last)] : [businessId, staffUserId, fromDay(first - 1)],
    )
  ).rows;
  if (!rows.length) return null;
  const blocks = rows.map((r) => ({ date: r.start_date, startMinute: r.start_minute, durationMinutes: r.duration_minutes }));
  const lastBlock = toDay(blocks[blocks.length - 1]!.date) + 1;
  for (const d of occurrenceDays(schedule, first, lastBlock + 1)) {
    const date = fromDay(d);
    if (overlapsBusy({ date, startMinute: schedule.startMinute, durationMinutes: schedule.durationMinutes }, blocks)) return date;
  }
  return null;
}

export async function inTransaction<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export const DEFAULT_SERVICES: Record<string, Array<{ name: string; duration: number; priceCents: number }>> = {
  massage: [
    { name: "30-minute massage", duration: 30, priceCents: 0 },
    { name: "60-minute massage", duration: 60, priceCents: 0 },
    { name: "90-minute massage", duration: 90, priceCents: 0 },
  ],
};

export async function registerScheduling(
  app: FastifyInstance,
  { db, crypto, publicUrl, bookingLimit, textingAvailable = false, stripe }: { db: Db; crypto: FieldCrypto; publicUrl?: string; bookingLimit?: number; textingAvailable?: boolean; stripe: StripeApi },
): Promise<void> {
  const todayOf = async (businessId: string) => utcToZoned(Date.now(), (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone).date;
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : null);
  /** Offers freed time to the waitlist (set once online booking is registered, below). */
  let notifyOpening: NotifyOpening = async () => 0;
  const opened = (businessId: string, row: AppointmentRow, day: string) =>
    notifyOpening({ businessId, staffUserId: row.staff_user_id, date: day, startMinute: row.start_minute, durationMinutes: row.duration_minutes }).catch(() => 0);

  // ---- Staff ----------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/staff", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const { rows } = await db.query(
      `SELECT u.id, u.name_enc, m.role, m.specialty FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk') ORDER BY m.created_at`,
      [m.businessId],
    );
    return { staff: rows.map((r) => ({ id: r.id, name: crypto.decrypt(r.name_enc), role: r.role, specialty: r.specialty })) };
  });

  // ---- Clients (PHI: encrypted, every access audited) -------------------------
  const clientBody = z.object({
    name: z.string().trim().min(1, "Enter the client's name.").max(120),
    phone: z.string().trim().max(40).optional().default(""),
    email: z.union([z.literal(""), z.email().max(254)]).optional().default(""),
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/clients", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    // Only the clients this person may see: their own, and those who agreed to share with them.
    const { rows } = await db.query(
      `SELECT c.id, c.name_enc, c.phone_enc, c.email_enc, c.parent_id, p.name_enc AS parent_enc FROM clients c LEFT JOIN clients p ON p.id = c.parent_id WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`,
      [m.businessId, m.userId],
    );
    await recordAudit(db, { action: "client.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip, metadata: { count: rows.length } });
    const clients = rows.map((r) => ({ id: r.id, name: crypto.decrypt(r.name_enc), phone: dec(r.phone_enc) ?? "", email: dec(r.email_enc) ?? "", ...(r.parent_id ? { parentName: crypto.decrypt(r.parent_enc) } : {}) }));
    return { clients: clients.sort((a, b) => a.name.localeCompare(b.name)) };
  });

  /** One client's phone and email, for calling or texting from a visit. Read only when asked, and audited. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/contact", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = uuid.safeParse(req.params.clientId);
    if (!clientId.success) throw new HttpError(404, "not_found");
    await requireClient(db, m, clientId.data);
    const c = (await db.query("SELECT id, phone_enc, email_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId.data, m.businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.contact_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: c.id, ip: req.ip });
    return { phone: dec(c.phone_enc) ?? "", email: dec(c.email_enc) ?? "" };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/clients", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    await requireAgreement(db, m.businessId);
    const b = clientBody.parse(req.body);
    const { providerId } = z.object({ providerId: uuid.optional() }).parse(req.body);
    // The front desk is never a client's provider: they add the client for the provider they book with.
    let provider = m.userId;
    if (m.role === "front_desk") {
      if (!providerId) throw new HttpError(400, "invalid_input", "Choose which provider this client is for.");
      const ok = await db.query(`SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2 AND role NOT IN ('bookkeeper','accountant','front_desk')`, [m.businessId, providerId]);
      if (!ok.rowCount) throw new HttpError(400, "invalid_input", "Choose a provider from this business.");
      provider = providerId;
    }
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO clients (business_id, name_enc, phone_enc, email_enc) VALUES ($1,$2,$3,$4) RETURNING id",
      [m.businessId, crypto.encrypt(b.name), b.phone ? crypto.encrypt(b.phone) : null, b.email ? crypto.encrypt(b.email) : null],
    );
    // The person who adds a client is their provider (the only one who sees them, until the client agrees to share).
    await grantProvider(db, m.businessId, rows[0]!.id, provider, "created", m.userId);
    await recordAudit(db, { action: "client.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: rows[0]!.id, ip: req.ip });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  /** A provider of this business (not a bookkeeper or front desk), or a 400. */
  async function requireProvider(businessId: string, userId: string) {
    const ok = await db.query(`SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2 AND role NOT IN ('bookkeeper','accountant','front_desk')`, [businessId, userId]);
    if (!ok.rowCount) throw new HttpError(400, "invalid_input", "Choose a provider from this business.");
  }

  /**
   * Adds many clients at once (one-button import). The clients become the chosen provider's (the importer's by
   * default). A client already there (same name, among that provider's clients) is never overwritten: only
   * missing phone, email and birthday are filled in.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/clients/import", { bodyLimit: 5_000_000 }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    if (!canImport(m.role, "clients")) throw new HttpError(403, "forbidden", "Only the owner and admins can import clients.");
    await requireAgreement(db, m.businessId);
    const { clients, providerId } = z
      .object({
        clients: z.array(clientBody.extend({ birthday: z.string().regex(/^\d{2}-\d{2}$/).nullable().optional() })).min(1).max(5000),
        providerId: uuid.optional(),
      })
      .parse(req.body);
    const provider = providerId ?? m.userId;
    if (provider !== m.userId) await requireProvider(m.businessId, provider);
    const key = (n: string) => n.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const created: Array<{ id: string; name: string }> = [];
    const matched: Array<{ id: string; name: string }> = [];
    const skipped: string[] = [];
    let filled = 0;
    await inTransaction(db, async (c) => {
      // Duplicates are looked for among the provider's own clients only.
      const existing = await c.query<{ id: string; name_enc: string; phone_enc: string | null; email_enc: string | null; birthday_enc: string | null }>(
        `SELECT c.id, c.name_enc, c.phone_enc, c.email_enc, c.birthday_enc FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`,
        [m.businessId, provider],
      );
      const seen = new Map(existing.rows.map((r) => [key(crypto.decrypt(r.name_enc)), r]));
      for (const cl of clients) {
        const have = seen.get(key(cl.name));
        if (have) {
          skipped.push(cl.name);
          matched.push({ id: have.id, name: cl.name });
          const phone = !have.phone_enc && cl.phone ? cl.phone : null;
          const email = !have.email_enc && cl.email ? cl.email : null;
          const birthday = !have.birthday_enc && cl.birthday ? cl.birthday : null;
          if (phone || email || birthday) {
            await c.query("UPDATE clients SET phone_enc = COALESCE(phone_enc, $2), email_enc = COALESCE(email_enc, $3), birthday_enc = COALESCE(birthday_enc, $4) WHERE id = $1", [
              have.id, phone ? crypto.encrypt(phone) : null, email ? crypto.encrypt(email) : null, birthday ? crypto.encrypt(birthday) : null,
            ]);
            have.phone_enc ??= phone ? "x" : null;
            have.email_enc ??= email ? "x" : null;
            have.birthday_enc ??= birthday ? "x" : null;
            filled++;
          }
          continue;
        }
        const { rows } = await c.query<{ id: string }>(
          "INSERT INTO clients (business_id, name_enc, phone_enc, email_enc, birthday_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id",
          [m.businessId, crypto.encrypt(cl.name), cl.phone ? crypto.encrypt(cl.phone) : null, cl.email ? crypto.encrypt(cl.email) : null, cl.birthday ? crypto.encrypt(cl.birthday) : null],
        );
        await grantProvider(c, m.businessId, rows[0]!.id, provider, "import", m.userId);
        seen.set(key(cl.name), { id: rows[0]!.id, name_enc: "", phone_enc: cl.phone || null, email_enc: cl.email || null, birthday_enc: cl.birthday ?? null });
        created.push({ id: rows[0]!.id, name: cl.name });
      }
    });
    await recordAudit(db, {
      action: "client.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip,
      metadata: { created: created.length, skipped: skipped.length, filled, forOther: provider !== m.userId },
    });
    return { created, skipped, matched, filled };
  });

  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const clientId = uuid.parse(req.params.clientId);
    await requireClient(db, m, clientId);
    const b = clientBody.parse(req.body);
    // Agreeing to texts was for the old number: a new number needs the client's OK again.
    const before = (await db.query<{ phone_enc: string | null }>("SELECT phone_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId, m.businessId])).rows[0];
    const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").slice(-10);
    if (before && digits(before.phone_enc ? crypto.decrypt(before.phone_enc) : "") !== digits(b.phone)) {
      await db.query("UPDATE clients SET text_ok = false WHERE id = $1", [clientId]);
    }
    const r = await db.query(
      "UPDATE clients SET name_enc = $3, phone_enc = $4, email_enc = $5 WHERE id = $2 AND business_id = $1 AND archived_at IS NULL",
      [m.businessId, clientId, crypto.encrypt(b.name), b.phone ? crypto.encrypt(b.phone) : null, b.email ? crypto.encrypt(b.email) : null],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip });
    return { ok: true };
  });

  /** An organization (a team or company): staff may book it at overlapping times, each with a different staff member. */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/multi-booking", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const clientId = uuid.parse(req.params.clientId);
    await requireClient(db, m, clientId);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const r = await db.query("UPDATE clients SET multi_booking = $3 WHERE id = $2 AND business_id = $1 AND archived_at IS NULL", [m.businessId, clientId, enabled]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.multi_booking", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { enabled } });
    return { enabled };
  });

  // ---- Services ---------------------------------------------------------------
  const serviceBody = z.object({
    name: z.string().trim().min(1, "Enter a service name.").max(120),
    durationMinutes: z.number().int().min(5).max(720),
    priceCents: z.number().int().min(0).max(10_000_000).default(0),
    /** Who does it: a specialty, or null/left out for anyone on the team. */
    specialty: z.enum(SPECIALTY_IDS as [string, ...string[]]).nullable().optional(),
    /** Personal training: its visits get the training forms (owner, 2026-12-23). Left out: guessed from the name and who does it. */
    training: z.boolean().optional(),
    /** A lesson: its visits get attendance and a lesson note (owner, 2026-12-24). Left out: guessed from the name and who does it, where Lessons is on. */
    lesson: z.boolean().optional(),
    /** Lashes, brows, waxing or tanning: asks for the beauty form; and whether it needs a patch test (owner, 2026-12-24). Left out: guessed, where that part is on. */
    beauty: z.boolean().optional(),
    patchTest: z.boolean().optional(),
    /** Where it happens (owner, 2026-12-24); only "client" asks for an address. */
    place: z.enum(SERVICE_PLACES).default("client"),
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/services", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const { rows } = await db.query(
      "SELECT id, name, duration_minutes, price_cents, taxable, bookable, specialty, training, lesson, beauty, patch_test, uses_room, room_ids, deposit_kind, deposit_value, place FROM services WHERE business_id = $1 AND active ORDER BY specialty NULLS FIRST, duration_minutes, name",
      [m.businessId],
    );
    // What the people on the team do, so the Services screen can suggest their usual services.
    const team = await db.query<{ specialty: string }>(
      "SELECT DISTINCT specialty FROM memberships WHERE business_id = $1 AND specialty IS NOT NULL ORDER BY specialty",
      [m.businessId],
    );
    return {
      services: rows.map((r) => ({ id: r.id, name: r.name, place: r.place, durationMinutes: r.duration_minutes, priceCents: r.price_cents, taxable: r.taxable, bookable: r.bookable, specialty: r.specialty, training: r.training, lesson: r.lesson, beauty: r.beauty, patchTest: r.patch_test, usesRoom: r.uses_room, roomIds: r.room_ids,
        deposit: r.deposit_kind ? { kind: r.deposit_kind, value: r.deposit_value } : null })),
      teamSpecialties: team.rows.map((r) => r.specialty),
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/services", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = serviceBody.parse(req.body);
    const lesson = b.lesson ?? (b.training !== true && looksLikeLesson(b.name, b.specialty) && (await lessonsOn(db, m.businessId)));
    const beauty = b.beauty ?? (!lesson && b.training !== true && looksLikeBeauty(b.name, b.specialty) && (await beautyOn(db, m.businessId)));
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO services (business_id, name, duration_minutes, price_cents, specialty, training, lesson, beauty, patch_test, place) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
      [m.businessId, b.name, b.durationMinutes, b.priceCents, b.specialty ?? null, !lesson && !beauty && (b.training ?? looksLikeTraining(b.name, b.specialty)), lesson, beauty, beauty && (b.patchTest ?? looksLikePatchTest(b.name)), b.place],
    );
    await recordAudit(db, { action: "service.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", resourceId: rows[0]!.id, ip: req.ip });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  /** A service's deposit for online booking: a dollar amount (cents) or a percent of the price; null for none. */
  app.put<{ Params: { id: string; serviceId: string } }>("/api/businesses/:id/services/:serviceId/deposit", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const serviceId = uuid.parse(req.params.serviceId);
    const b = z
      .object({
        deposit: z
          .discriminatedUnion("kind", [
            z.object({ kind: z.literal("amount"), value: z.number().int().min(1, "Enter a deposit of at least 1 cent.").max(1_000_000, "Keep deposits under $10,000.") }),
            z.object({ kind: z.literal("percent"), value: z.number().int().min(1, "Enter a percent from 1 to 100.").max(100, "Enter a percent from 1 to 100.") }),
          ])
          .nullable(),
      })
      .parse(req.body);
    const r = await db.query("UPDATE services SET deposit_kind = $3, deposit_value = $4 WHERE id = $2 AND business_id = $1 AND active", [
      m.businessId, serviceId, b.deposit?.kind ?? null, b.deposit?.value ?? null,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "service.deposit", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", resourceId: serviceId, ip: req.ip, metadata: { kind: b.deposit?.kind ?? null, value: b.deposit?.value ?? null } });
    return { ok: true };
  });

  /**
   * Removes a service: it leaves the Services list, new bookings, online booking, checkout and the
   * business page. It is kept (marked inactive) so visits, sales and invoices that used it keep its name.
   */
  app.delete<{ Params: { id: string; serviceId: string } }>("/api/businesses/:id/services/:serviceId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const serviceId = uuid.safeParse(req.params.serviceId);
    if (!serviceId.success) throw new HttpError(404, "not_found");
    const r = await db.query("UPDATE services SET active = false WHERE id = $1 AND business_id = $2 AND active", [serviceId.data, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "service.remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", resourceId: serviceId.data, ip: req.ip });
    return { removed: true };
  });

  // ---- Appointments ----------------------------------------------------------
  const appointmentBody = z.object({
    staffUserId: uuid,
    clientId: uuid,
    serviceId: uuid.nullable().optional(),
    date,
    startMinute: z.number().int(),
    durationMinutes: z.number().int(),
    recurrence: recurrenceSchema.nullable().optional(),
    /** Book even outside working hours or during time off (never past a double-booking). */
    allowOutsideHours: z.boolean().optional(),
    /** Dates already skipped in a repeating series (used by imports). */
    skipDates: z.array(date).max(MAX_SKIP_DATES).optional(),
    /** A room chosen by the person; otherwise the first free room the service can use. */
    roomId: uuid.nullable().optional(),
    /** Where the job is; left out, the client's main address (businesses that use job addresses). */
    addressId: uuid.nullable().optional(),
  });

  async function assertBelongs(businessId: string, staffUserId: string, clientId: string, serviceId: string | null | undefined) {
    const { rows } = await db.query(
      `SELECT
         EXISTS(SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2 AND role NOT IN ('bookkeeper','accountant','front_desk')) AS staff_ok,
         EXISTS(SELECT 1 FROM clients WHERE business_id = $1 AND id = $3 AND archived_at IS NULL) AS client_ok,
         ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM services WHERE business_id = $1 AND id = $4)) AS service_ok`,
      [businessId, staffUserId, clientId, serviceId ?? null],
    );
    const r = rows[0];
    if (!r.staff_ok) throw new HttpError(400, "invalid_input", "Choose a staff member from this business.");
    if (!r.client_ok) throw new HttpError(400, "invalid_input", "Choose a client from this business.");
    if (!r.service_ok) throw new HttpError(400, "invalid_input", "Choose a service from this business.");
  }

  /** A visit is only booked with someone who may see the client. */
  async function requireShared(businessId: string, staffUserId: string, clientId: string) {
    if (await canSeeClient(db, businessId, staffUserId, clientId)) return;
    throw new HttpError(
      403,
      "client_not_shared",
      "This client has not agreed to share their information with that provider. Record the client's OK on the client page (Sharing) first, or book with their own provider.",
    );
  }

  /** An appointment whose client the person may see (otherwise "not found": another provider's visit). */
  async function loadAppointment(m: { businessId: string; userId: string }, appointmentId: string): Promise<AppointmentRow> {
    const row = await loadAppointmentRow(m.businessId, appointmentId);
    await requireClient(db, m, row.client_id);
    return row;
  }

  async function loadAppointmentRow(businessId: string, appointmentId: string): Promise<AppointmentRow> {
    const id = uuid.safeParse(appointmentId);
    if (!id.success) throw new HttpError(404, "not_found");
    const { rows } = await db.query<AppointmentRow>(
      `SELECT id, staff_user_id, client_id, service_id, start_date, start_minute, duration_minutes, recurrence, skip_dates, room_id, address_id, place
         FROM appointments WHERE id = $1 AND business_id = $2 AND cancelled_at IS NULL`,
      [id.data, businessId],
    );
    if (!rows[0]) throw new HttpError(404, "not_found");
    return rows[0];
  }

  /** Every visit between two dates, expanded from one-time appointments and never-ending series. */
  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>("/api/businesses/:id/appointments", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const from = date.parse(req.query.from);
    const to = date.parse(req.query.to);
    const fromN = toDay(from);
    const toN = toDay(to);
    if (toN < fromN || toN - fromN > 62) throw new HttpError(400, "invalid_input", "Show at most about two months at a time.");
    const { rows } = await db.query<AppointmentRow & { client_name_enc: string; service_name: string | null; service_price_cents: number | null; service_taxable: boolean | null; service_training: boolean | null; service_lesson: boolean; service_beauty: boolean; service_patch_test: boolean | null; patch_test_enc: string | null; room_name: string | null; address_label_enc: string | null; job_address_enc: string | null; access_notes_enc: string | null }>(
      `SELECT a.id, a.staff_user_id, a.client_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, a.room_id,
              c.name_enc AS client_name_enc, s.name AS service_name, s.price_cents AS service_price_cents, s.taxable AS service_taxable, s.training AS service_training, ${isLessonSql("s")} AS service_lesson, ${isBeautySql("s")} AS service_beauty, s.patch_test AS service_patch_test, c.patch_test_enc, r.name AS room_name, a.address_id, a.place, ca.label_enc AS address_label_enc, ca.address_enc AS job_address_enc, ca.access_notes_enc
         FROM appointments a JOIN clients c ON c.id = a.client_id LEFT JOIN services s ON s.id = a.service_id LEFT JOIN rooms r ON r.id = a.room_id
              LEFT JOIN client_addresses ca ON ca.id = a.address_id AND EXISTS (SELECT 1 FROM businesses ab WHERE ab.id = a.business_id AND ${addressesOnSql("ab")})
        WHERE a.business_id = $1 AND a.cancelled_at IS NULL AND a.start_date <= $2 AND ${mayOccurOnOrAfter("a", 3)}`,
      [m.businessId, to, fromDay(fromN - 1)],
    );
    const canSeeNames = can(m.role, "phi:read");
    const { timezone: tz, health, months } = (await db.query<{ timezone: string; health: boolean; months: number }>("SELECT timezone, NOT 'intake' = ANY(menu_off) AS health, patch_test_months AS months FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const today = utcToZoned(Date.now(), tz).date;
    // The front desk sees that a patch test is needed, never that the client reacted to one.
    const whole = rows.some((r) => r.service_beauty && r.service_patch_test)
      ? new Set((await db.query<{ id: string }>(`SELECT c.id FROM clients c WHERE c.business_id = $1 AND ${fullSql("c", 2)}`, [m.businessId, m.userId])).rows.map((r) => r.id))
      : new Set<string>();
    const patchFor = (clientId: string, enc: string | null, date: string): PatchTestStatus | null => {
      if (date < today) return null;
      const status = patchTestStatus(patchTestOf(crypto, enc), months, date);
      return status === "ok" ? null : status === "reacted" && !whole.has(clientId) ? "old" : status;
    };
    // Other providers' visits show as "Busy": the time only, no client or service.
    const visible = canSeeNames ? await visibleClientIds(db, m.businessId, m.userId) : new Set<string>();
    const visits = rows.flatMap((r) => {
      const schedule = toSchedule(r);
      const mine = visible.has(r.client_id);
      return occurrenceDays(schedule, fromN, toN + 1).map((d) => ({
        appointmentId: r.id,
        date: fromDay(d),
        startMinute: r.start_minute,
        durationMinutes: r.duration_minutes,
        staffUserId: r.staff_user_id,
        /** Another provider's visit (or no client details for this role): time only. */
        busy: !mine,
        clientId: mine ? r.client_id : "",
        clientName: mine ? crypto.decrypt(r.client_name_enc) : canSeeNames ? "Busy" : "Client",
        serviceName: mine ? r.service_name : null,
        repeating: r.recurrence !== null,
        recurrence: mine ? r.recurrence : null,
        serviceId: mine ? r.service_id : null,
        servicePriceCents: mine ? (r.service_price_cents ?? 0) : 0,
        serviceTaxable: mine ? (r.service_taxable ?? false) : false,
        /** Personal training: the training forms instead of the massage forms and SOAP note. */
        training: mine ? (r.service_training ?? false) : false,
        /** A lesson: attendance and a lesson note instead of the visit forms (owner, 2026-12-24). */
        lesson: mine ? r.service_lesson : false,
        /** Lashes, brows, waxing or tanning: the beauty form instead of the health history. */
        beauty: mine ? r.service_beauty : false,
        /** A patch test that's missing, old or went badly: a warning, never a block. Upcoming visits only. */
        patchTest: mine && r.service_beauty && r.service_patch_test ? patchFor(r.client_id, r.patch_test_enc, fromDay(d)) : null,
        summary: mine ? describeSchedule(schedule) : "",
        /** Rooms are the business's own; a busy visit still shows its room is taken. */
        roomId: r.room_id ?? null,
        roomName: r.room_name,
        /** Where the job is. Its access notes: only for the owner and the staff on it. */
        address: mine && r.job_address_enc ? { id: r.address_id!, label: crypto.decrypt(r.address_label_enc!), address: crypto.decrypt(r.job_address_enc) } : null,
        /** At the client's address, at the business, or by phone or video. */
        place: r.place,
        accessNotes: mine && r.access_notes_enc && (m.role === "owner" || r.staff_user_id === m.userId) ? crypto.decrypt(r.access_notes_enc) : null,
      }));
    });
    const timeOff = (
      await db.query<{ id: string; user_id: string; start_date: string; end_date: string; label: string }>(
        "SELECT id, user_id, start_date, end_date, label FROM staff_time_off WHERE business_id = $1 AND start_date <= $3 AND end_date >= $2 ORDER BY start_date",
        [m.businessId, from, to],
      )
    ).rows.map((t) => ({ id: t.id, userId: t.user_id, startDate: t.start_date, endDate: t.end_date, label: t.label }));
    // Busy times from people's own calendars: the title only for its own person, "Busy" for everyone else.
    const busyTimes = (
      await db.query<{ id: string; user_id: string; start_date: string; start_minute: number; duration_minutes: number; title_enc: string }>(
        "SELECT id, user_id, start_date, start_minute, duration_minutes, title_enc FROM calendar_busy WHERE business_id = $1 AND start_date BETWEEN $2 AND $3 ORDER BY start_date, start_minute",
        [m.businessId, from, to],
      )
    ).rows.map((b) => ({ id: b.id, userId: b.user_id, date: b.start_date, startMinute: b.start_minute, durationMinutes: b.duration_minutes, title: b.user_id === m.userId ? crypto.decrypt(b.title_enc) : null }));
    // A visit links to its first sale (its checkout); later extra purchases do not replace it.
    const sales = new Map<string, string>();
    for (const r of (
      await db.query<{ id: string; appointment_id: string; visit_date: string }>(
        "SELECT id, appointment_id, visit_date FROM sales WHERE business_id = $1 AND appointment_id IS NOT NULL AND visit_date BETWEEN $2 AND $3 ORDER BY created_at",
        [m.businessId, from, to],
      )
    ).rows) {
      const key = `${r.appointment_id}:${r.visit_date}`;
      if (!sales.has(key)) sales.set(key, r.id);
    }
    const notes = new Map(
      (
        await db.query<{ id: string; appointment_id: string; visit_date: string; signed_at: string | null }>(
          "SELECT id, appointment_id, visit_date, signed_at FROM soap_notes WHERE business_id = $1 AND appointment_id IS NOT NULL AND visit_date BETWEEN $2 AND $3",
          [m.businessId, from, to],
        )
      ).rows.map((r) => [`${r.appointment_id}:${r.visit_date}`, { id: r.id, signed: r.signed_at !== null }]),
    );
    const visitForms = new Map(
      (
        await db.query<{ id: string; appointment_id: string; visit_date: string; finished_at: Date | null }>(
          "SELECT id, appointment_id, visit_date, finished_at FROM training_visits WHERE business_id = $1 AND appointment_id IS NOT NULL AND visit_date BETWEEN $2 AND $3",
          [m.businessId, from, to],
        )
      ).rows.map((r) => [`${r.appointment_id}:${r.visit_date}`, { id: r.id, finished: r.finished_at !== null }]),
    );
    // Attendance of lessons, and which visits make up a missed one (by their appointment: a make-up is a single visit).
    const attended = new Map<string, { attendance: string | null; missedChoice: string | null; note: boolean }>();
    const makeups = new Map<string, { date: string; paid: boolean }>();
    if (visits.some((v) => v.lesson)) {
      for (const r of (
        await db.query<{ appointment_id: string; visit_date: string; attendance: string | null; missed_choice: string | null; note: boolean }>(
          "SELECT appointment_id, visit_date, attendance, missed_choice, content_enc IS NOT NULL AS note FROM lesson_visits WHERE business_id = $1 AND visit_date BETWEEN $2 AND $3",
          [m.businessId, from, to],
        )
      ).rows) attended.set(`${r.appointment_id}:${r.visit_date}`, { attendance: r.attendance, missedChoice: r.missed_choice, note: r.note });
      for (const r of (
        await db.query<{ id: string; date: string; paid: boolean }>(
          `SELECT l.made_up_appointment_id AS id, l.visit_date AS date, ${paidLessonSql("l")} AS paid FROM lesson_visits l WHERE l.business_id = $1 AND l.made_up_appointment_id = ANY($2)`,
          [m.businessId, visits.filter((v) => v.lesson).map((v) => v.appointmentId)],
        )
      ).rows) makeups.set(r.id, { date: r.date, paid: r.paid });
    }
    const noShows = new Map(
      (
        await db.query<{ id: string; appointment_id: string; visit_date: string; fee_cents: number; fee_status: string }>(
          "SELECT id, appointment_id, visit_date, fee_cents, fee_status FROM visit_outcomes WHERE business_id = $1 AND kind = 'no_show' AND visit_date BETWEEN $2 AND $3",
          [m.businessId, from, to],
        )
      ).rows.map((r) => [`${r.appointment_id}:${r.visit_date}`, { id: r.id, feeCents: r.fee_cents, feeStatus: r.fee_status }]),
    );
    // Online deposits: paid (on account until checkout), used at checkout, kept or refunded.
    const deposits = new Map(
      (
        await db.query<{ appointment_id: string; visit_date: string; amount_cents: number; settled_cents: number | null; status: string }>(
          "SELECT appointment_id, visit_date, amount_cents, settled_cents, status FROM booking_deposits WHERE business_id = $1 AND status IN ('paid','applied','kept','refunded') AND visit_date BETWEEN $2 AND $3",
          [m.businessId, from, to],
        )
      ).rows.map((r) => [`${r.appointment_id}:${r.visit_date}`, { cents: r.status === "paid" || r.status === "applied" ? r.amount_cents : (r.settled_cents ?? 0), status: r.status }]),
    );
    // Monthly billing: whether each visit is waiting for the month's invoice, on one, or paid there.
    const billed = new Map<string, { invoiceId: string; paid: boolean }>();
    const monthly = new Map<string, string>();
    {
      const ids = [...new Set(visits.filter((v) => !v.busy).map((v) => v.appointmentId))];
      if (ids.length) {
        for (const r of (
          await db.query<{ appointment_id: string; visit_date: string; invoice_id: string; paid: boolean }>(
            `SELECT l.appointment_id, l.visit_date, i.id AS invoice_id,
                    (i.state = 'sent' AND COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0) >= i.total_cents) AS paid
               FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
              WHERE i.business_id = $1 AND i.state <> 'void' AND l.appointment_id = ANY($2) AND l.visit_date BETWEEN $3 AND $4`,
            [m.businessId, ids, from, to],
          )
        ).rows) billed.set(`${r.appointment_id}:${r.visit_date}`, { invoiceId: r.invoice_id, paid: r.paid });
        const cids = [...new Set(visits.filter((v) => !v.busy).map((v) => v.clientId))];
        for (const r of (
          await db.query<{ id: string; since: string }>("SELECT id, bill_monthly_since AS since FROM clients WHERE business_id = $1 AND id = ANY($2) AND bill_monthly", [m.businessId, cids])
        ).rows) monthly.set(r.id, r.since);
      }
    }
    // Intake forms: upcoming visits for clients without the consent form for that kind of visit, or whose health history
    // is missing or out of date by the visit (dates only; nothing is decrypted).
    const clientIds = [...new Set(visits.filter((v) => !v.busy).map((v) => v.clientId))];
    const latestForms = new Map<string, string>();
    if (clientIds.length) {
      for (const r of (
        await db.query<{ client_id: string; kind: string; signed_date: string }>(
          "SELECT client_id, kind, max(signed_date) AS signed_date FROM intake_forms WHERE business_id = $1 AND client_id = ANY($2) GROUP BY client_id, kind",
          [m.businessId, clientIds],
        )
      ).rows) latestForms.set(`${r.client_id}:${r.kind}`, r.signed_date);
    }
    const insured = clientIds.length > 0 && (await billsInsurance(db, m.businessId));
    for (const v of visits as Array<(typeof visits)[number] & { duringTimeOff?: boolean; lessonMark?: { attendance: string | null; missedChoice: string | null; note: boolean } | null; makeup?: { date: string; paid: boolean } | null; saleId?: string | null; note?: { id: string; signed: boolean } | null; visitForm?: { id: string; finished: boolean } | null; noShow?: boolean; noShowFee?: { id: string; feeCents: number; feeStatus: string } | null; formsNeeded?: boolean; billing?: { status: "monthly" | "invoiced" | "paid"; invoiceId: string | null } | null; deposit?: { cents: number; status: string } | null }>) {
      v.formsNeeded =
        v.date >= today &&
        !v.lesson &&
        (v.training
          ? !latestForms.has(`${v.clientId}:training_consent`) || healthHistoryDue(latestForms.get(`${v.clientId}:training`) ?? null, v.date)
          : v.beauty
            ? healthHistoryDue(latestForms.get(`${v.clientId}:beauty`) ?? null, v.date)
          : health &&
            (!latestForms.has(`${v.clientId}:consent`) || healthHistoryDue(latestForms.get(`${v.clientId}:health_history`) ?? null, v.date) || (insured && healthHistoryDue(latestForms.get(`${v.clientId}:insurance`) ?? null, v.date))));
      v.lessonMark = v.lesson ? (attended.get(`${v.appointmentId}:${v.date}`) ?? { attendance: null, missedChoice: null, note: false }) : null;
      v.makeup = (v.lesson && makeups.get(v.appointmentId)) || null;
      v.noShow = noShows.has(`${v.appointmentId}:${v.date}`);
      const ns = noShows.get(`${v.appointmentId}:${v.date}`);
      v.noShowFee = ns && ns.feeStatus !== "none" ? ns : null;
      v.note = notes.get(`${v.appointmentId}:${v.date}`) ?? null;
      v.visitForm = visitForms.get(`${v.appointmentId}:${v.date}`) ?? null;
      v.deposit = deposits.get(`${v.appointmentId}:${v.date}`) ?? null;
      v.duringTimeOff = timeOff.some((t) => t.userId === v.staffUserId && t.startDate <= v.date && v.date <= t.endDate);
      v.saleId = sales.get(`${v.appointmentId}:${v.date}`) ?? null;
      const onInvoice = billed.get(`${v.appointmentId}:${v.date}`);
      const since = monthly.get(v.clientId);
      v.billing = onInvoice
        ? { status: onInvoice.paid ? "paid" : "invoiced", invoiceId: onInvoice.invoiceId }
        : !v.saleId && !v.noShow && !v.makeup?.paid && since !== undefined && v.date >= since
          ? { status: "monthly", invoiceId: null }
          : null;
      if (v.busy) {
        // Nothing about another provider's client: not their forms, notes, payment or attendance.
        v.formsNeeded = false;
        v.noShow = false;
        v.noShowFee = null;
        v.lessonMark = null;
        v.makeup = null;
        v.note = null;
        v.visitForm = null;
        v.saleId = null;
        v.billing = null;
        v.deposit = null;
      }
    }
    visits.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
    await recordAudit(db, { action: "appointment.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", ip: req.ip, metadata: { from, to, count: visits.length } });
    // Whose workouts this person sees, for the Workouts button on a visit (owner, 2026-12-23).
    const trained = new Set(
      can(m.role, "notes:write") && clientIds.length
        ? (
            await db.query<{ id: string }>(
              `SELECT c.id FROM clients c JOIN businesses b ON b.id = c.business_id AND b.workouts_on WHERE c.business_id = $1 AND c.id = ANY($3) AND ${seesWorkoutsSql("c.id", 2, m.role)}
                AND ($2::uuid IS NOT NULL) AND (${hasWorkoutsSql("c.id")} OR EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = c.id))`,
              [m.businessId, m.userId, clientIds],
            )
          ).rows.map((r) => r.id)
        : [],
    );
    return { visits: visits.map((v) => ({ ...v, workouts: !v.busy && trained.has(v.clientId) })), timeOff, busyTimes, videoTimes: await videoBlocks(db, m.businessId, from, to) };
  });

  /** Books one appointment: validates, then checks double-booking (always) and hours (unless booked anyway). */
  async function createAppointment(m: { businessId: string; userId: string }, b: z.infer<typeof appointmentBody>, ip: string, source: "staff" | "online" = "staff", opts: { roomOptional?: boolean; imported?: boolean } = {}) {
    const schedule: Schedule = {
      startDate: b.date,
      startMinute: b.startMinute,
      durationMinutes: b.durationMinutes,
      recurrence: (b.recurrence ?? null) as Recurrence | null,
      skipDates: b.recurrence ? [...new Set(b.skipDates ?? [])].sort() : [],
    };
    checkSchedule(schedule);
    await assertBelongs(m.businessId, b.staffUserId, b.clientId, b.serviceId);
    if (source === "staff") {
      // An import by the owner or an admin books another provider's client without the importer seeing them.
      if (!opts.imported) await requireClient(db, m, b.clientId);
      await requireShared(m.businessId, b.staffUserId, b.clientId);
    }
    // Where the job is: the one chosen, else the client's main address (none for a service at the business, or by phone or video).
    const place = await servicePlace(db, b.serviceId);
    let addressId: string | null = null;
    if (await addressesOn(db, m.businessId)) {
      if (b.addressId) await requireAddress(db, b.clientId, b.addressId);
      addressId = b.addressId === undefined ? (place === "client" ? await mainAddress(db, b.clientId) : null) : b.addressId;
    }
    const id = await inTransaction(db, async (c) => {
      const who = { online: source === "online" };
      const conflicts = await conflictsFor(c, m.businessId, b.staffUserId, b.clientId, schedule, undefined, who);
      if (conflicts.length) throw await conflictErrorWithPlan(c, m.businessId, b.staffUserId, b.clientId, schedule, conflicts, undefined, who);
      if (!b.allowOutsideHours) {
        const problem = await availabilityProblem(c, m.businessId, b.staffUserId, schedule);
        if (problem) throw problem;
      }
      const roomId = await assignRoom(c, m.businessId, { serviceId: b.serviceId ?? null, schedule, want: b.roomId, optional: opts.roomOptional });
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO appointments (business_id, staff_user_id, client_id, service_id, start_date, start_minute, duration_minutes, recurrence, skip_dates, created_by, source, room_id, address_id, place)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [m.businessId, b.staffUserId, b.clientId, b.serviceId ?? null, b.date, b.startMinute, b.durationMinutes, schedule.recurrence, schedule.skipDates, m.userId, source, roomId, addressId, place],
      );
      return rows[0]!.id;
    });
    await recordAudit(db, {
      action: "appointment.create", outcome: "success", actorUserId: source === "online" ? null : m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: id, ip,
      metadata: { repeating: schedule.recurrence !== null, outsideHoursAllowed: b.allowOutsideHours === true, source, skippedDates: schedule.skipDates?.length ?? 0 },
    });
    return { id, summary: describeSchedule(schedule), skippedDates: schedule.skipDates ?? [] };
  }

  app.post<{ Params: { id: string } }>("/api/businesses/:id/appointments", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const body = appointmentBody.parse(req.body);
    /** Staff book anyway (a medical or other forgivable reason); the charge stays owed. */
    const { allowUnpaidFee, emailClient } = z.object({ allowUnpaidFee: z.boolean().optional(), emailClient: z.boolean().optional() }).parse(req.body);
    // The cancellation policy: an unpaid no-show or late-cancel charge is paid (or waived) before booking again.
    const owes = body.clientId ? await owesFee(db, m.businessId, body.clientId) : false;
    if (owes && !allowUnpaidFee) {
      throw new HttpError(409, "fee_owed", "This client has an unpaid no-show or late-cancel charge. Charge it or waive it on their page before booking another visit.");
    }
    const result = await createAppointment(m, body, req.ip);
    // Who booked past an unpaid charge, and when (ids only).
    if (owes) {
      await recordAudit(db, { action: "appointment.fee_override", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: result.id, ip: req.ip, metadata: { clientId: body.clientId } });
    }
    // The client's confirmation email: sent unless the person booking unchecked it (owner, 2026-12-21).
    const first = firstVisitDate(body.date, body.startMinute, body.durationMinutes, (body.recurrence ?? null) as Recurrence | null, body.recurrence ? (body.skipDates ?? []) : []);
    const clientEmail = await emailClientAboutVisit(db, crypto, {
      kind: "confirmation", businessId: m.businessId, appointmentId: result.id, clientId: body.clientId ?? null, staffUserId: body.staffUserId,
      date: first, minute: body.startMinute, durationMinutes: body.durationMinutes, publicUrl, send: emailClient !== false,
    });
    return reply.status(201).send({ ...result, clientEmail });
  });

  /**
   * Books many appointments in one request (calendar imports). Each one gets the
   * same checks as a normal booking; results are reported one by one.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/appointments/import", { bodyLimit: 5_000_000 }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    if (!canImport(m.role, "appointments")) throw new HttpError(403, "forbidden", "Only the owner and admins can import appointments.");
    const { items } = z.object({ items: z.array(z.unknown()).min(1).max(2000) }).parse(req.body);
    const results: Array<{ ok: true; id: string } | { ok: false; error: string; message: string; conflicts?: unknown }> = [];
    for (const raw of items) {
      try {
        // Imported visits get a free room when there is one, and none rather than being refused.
        const r = await createAppointment(m, appointmentBody.parse(raw), req.ip, "staff", { roomOptional: true });
        results.push({ ok: true, id: r.id });
      } catch (err) {
        if (err instanceof HttpError) {
          results.push({ ok: false, error: err.code, message: err.message, ...("conflicts" in err ? { conflicts: (err as HttpError & { conflicts: unknown }).conflicts } : {}) });
        } else if (err instanceof z.ZodError) {
          results.push({ ok: false, error: "invalid_input", message: err.issues[0]?.message ?? "Invalid appointment." });
        } else throw err;
      }
    }
    return { results };
  });

  /**
   * Books appointments from another program's export by names (one-button import): each visit goes to the
   * provider named in the file (or chosen), with that provider's client of that name, added as their client
   * if they don't have one yet. The importer (owner or admin) needn't see the client: privacy between
   * providers holds, and the importer sees another provider's visits as Busy afterwards.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/appointments/import-named", { bodyLimit: 5_000_000 }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    if (!canImport(m.role, "appointments")) throw new HttpError(403, "forbidden", "Only the owner and admins can import appointments.");
    await requireAgreement(db, m.businessId);
    const { items } = z
      .object({
        items: z
          .array(
            z.object({
              clientName: z.string().trim().min(1).max(120),
              staffUserId: uuid,
              serviceName: z.string().trim().max(120).default(""),
              date,
              startMinute: z.number().int().min(0).max(1439),
              durationMinutes: z.number().int().min(5).max(720),
            }),
          )
          .min(1)
          .max(2000),
      })
      .parse(req.body);
    for (const staff of new Set(items.map((i) => i.staffUserId))) await requireProvider(m.businessId, staff);
    const key = (n: string) => n.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const services = new Map((await db.query<{ id: string; name: string }>("SELECT id, name FROM services WHERE business_id = $1 AND active", [m.businessId])).rows.map((r) => [key(r.name), r.id]));
    const clientsOf = new Map<string, Map<string, string>>();
    let newClients = 0;
    const results: Array<{ ok: true; id: string } | { ok: false; error: string; message: string; conflicts?: unknown }> = [];
    for (const it of items) {
      try {
        let theirs = clientsOf.get(it.staffUserId);
        if (!theirs) {
          const rows = (await db.query<{ id: string; name_enc: string }>(`SELECT c.id, c.name_enc FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`, [m.businessId, it.staffUserId])).rows;
          theirs = new Map(rows.map((r) => [key(crypto.decrypt(r.name_enc)), r.id]));
          clientsOf.set(it.staffUserId, theirs);
        }
        let clientId = theirs.get(key(it.clientName));
        if (!clientId) {
          clientId = await inTransaction(db, async (c) => {
            const id = (await c.query<{ id: string }>("INSERT INTO clients (business_id, name_enc) VALUES ($1,$2) RETURNING id", [m.businessId, crypto.encrypt(it.clientName)])).rows[0]!.id;
            await grantProvider(c, m.businessId, id, it.staffUserId, "import", m.userId);
            return id;
          });
          theirs.set(key(it.clientName), clientId);
          newClients++;
        }
        const r = await createAppointment(
          m,
          appointmentBody.parse({ staffUserId: it.staffUserId, clientId, serviceId: services.get(key(it.serviceName)) ?? null, date: it.date, startMinute: it.startMinute, durationMinutes: it.durationMinutes, allowOutsideHours: true }),
          req.ip,
          "staff",
          { roomOptional: true, imported: true },
        );
        results.push({ ok: true, id: r.id });
      } catch (err) {
        if (err instanceof HttpError) results.push({ ok: false, error: err.code, message: err.message, ...("conflicts" in err ? { conflicts: (err as HttpError & { conflicts: unknown }).conflicts } : {}) });
        else if (err instanceof z.ZodError) results.push({ ok: false, error: "invalid_input", message: err.issues[0]?.message ?? "Invalid appointment." });
        else throw err;
      }
    }
    await recordAudit(db, { action: "appointment.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", ip: req.ip, metadata: { booked: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, newClients } });
    return { results, newClients };
  });

  /** Turns a one-time appointment into one that repeats (for example, forever). */
  app.post<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/repeat", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    if (row.recurrence) throw new HttpError(409, "already_repeating", "This appointment already repeats.");
    const { recurrence, allowOutsideHours, skipDates } = z
      .object({ recurrence: recurrenceSchema, allowOutsideHours: z.boolean().optional(), skipDates: z.array(date).max(MAX_SKIP_DATES).optional() })
      .parse(req.body);
    const base = toSchedule(row);
    // The visit itself can't be skipped: it's the one being made to repeat.
    const skips = [...new Set([...(base.skipDates ?? []), ...(skipDates ?? [])])].filter((d) => d !== row.start_date).sort();
    const schedule: Schedule = { ...base, recurrence: recurrence as Recurrence, skipDates: skips };
    checkSchedule(schedule);
    await inTransaction(db, async (c) => {
      const conflicts = await conflictsFor(c, m.businessId, row.staff_user_id, row.client_id, schedule, row.id);
      if (conflicts.length) throw await conflictErrorWithPlan(c, m.businessId, row.staff_user_id, row.client_id, schedule, conflicts, row.id);
      if (!allowOutsideHours) {
        const problem = await availabilityProblem(c, m.businessId, row.staff_user_id, schedule);
        if (problem) throw problem;
      }
      // Every visit of the series needs its room: the same room if it's free each time, else another.
      const roomId = await assignRoom(c, m.businessId, { serviceId: row.service_id, schedule, prefer: row.room_id, excludeId: row.id });
      await c.query("UPDATE appointments SET recurrence = $2, room_id = $3, skip_dates = $4 WHERE id = $1", [row.id, schedule.recurrence, roomId, schedule.skipDates]);
    });
    const skipped = schedule.skipDates!.filter((d) => !(base.skipDates ?? []).includes(d));
    await recordAudit(db, { action: "appointment.repeat", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip, metadata: { skippedDates: skipped.length } });
    return { summary: describeSchedule(schedule), skippedDates: skipped };
  });

  /** Cancels one visit of a series (or a one-time appointment). The rest of the series keeps going. */
  app.post<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/cancel", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    const { date: day, late, chargeFee, emailClient } = z.object({ date, late: z.boolean().optional(), chargeFee: z.boolean().optional(), emailClient: z.boolean().optional() }).parse(req.body);
    let lateFee = 0;
    if (late && chargeFee !== false) {
      const fees = (await db.query<{ c: number; full: boolean }>("SELECT late_cancel_fee_cents AS c, late_cancel_full_price AS full FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
      lateFee = fees.full ? await visitPrice(db, m.businessId, row) : fees.c;
    }
    const schedule = toSchedule(row);
    if (!occurrenceDays(schedule, toDay(day), toDay(day) + 1).length) throw new HttpError(400, "invalid_input", "There is no visit on that date.");
    const today = await todayOf(m.businessId);
    // An online deposit is kept for a late cancellation that's charged; otherwise it goes back to the card.
    const keep = late === true && chargeFee !== false;
    const kept = await inTransaction(db, async (c) => {
      if (!row.recurrence) await c.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [row.id]);
      else await c.query("UPDATE appointments SET skip_dates = array_append(skip_dates, $2) WHERE id = $1", [row.id, day]);
      // A late cancellation is remembered for the client's record (ids and the date only).
      if (late) {
        await c.query(
          `INSERT INTO visit_outcomes (business_id, appointment_id, client_id, visit_date, kind, created_by, fee_cents, fee_status)
           VALUES ($1,$2,$3,$4,'late_cancel',$5,$6,CASE WHEN $6 > 0 THEN 'owed' ELSE 'none' END)
           ON CONFLICT (appointment_id, visit_date) DO UPDATE SET kind = 'late_cancel', created_by = EXCLUDED.created_by, created_at = now(),
             fee_cents = CASE WHEN visit_outcomes.fee_status IN ('paid','invoiced') THEN visit_outcomes.fee_cents ELSE EXCLUDED.fee_cents END,
             fee_status = CASE WHEN visit_outcomes.fee_status IN ('paid','invoiced') THEN visit_outcomes.fee_status ELSE EXCLUDED.fee_status END`,
          [m.businessId, row.id, row.client_id, day, m.userId, lateFee],
        );
      }
      return keep ? keepDeposit(c, crypto, { businessId: m.businessId, appointmentId: row.id, visitDate: day, userId: m.userId, today, reason: "late_cancel" }) : 0;
    });
    const refunded = keep ? 0 : await refundDeposit(db, crypto, stripe, { appointmentId: row.id, visitDate: day, userId: m.userId, today });
    await recordAudit(db, {
      action: "appointment.cancel_visit", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip,
      metadata: { date: day, late: late === true, feeCents: lateFee, depositKeptCents: kept, depositRefundedCents: refunded ?? 0 },
    });
    const offered = await opened(m.businessId, row, day);
    const clientEmail = await emailClientAboutVisit(db, crypto, {
      kind: "cancelled", businessId: m.businessId, appointmentId: row.id, clientId: row.client_id, staffUserId: row.staff_user_id,
      date: day, minute: row.start_minute, durationMinutes: row.duration_minutes, publicUrl, send: emailClient !== false,
    });
    return { ok: true, clientEmail, feeCents: Math.max(0, lateFee - kept), waitlistOffered: offered, depositKeptCents: kept, depositRefundedCents: refunded ?? 0, depositRefundFailed: refunded === null };
  });

  /** Marks one visit as a no-show (it stays on the schedule, marked), or takes the mark off. Only for today or earlier. */
  app.post<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/no-show", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    const { date: day, noShow, chargeFee } = z.object({ date, noShow: z.boolean(), chargeFee: z.boolean().optional() }).parse(req.body);
    let fee = 0;
    let kept = 0;
    let refunded: number | null = 0;
    if (!occurrenceDays(toSchedule(row), toDay(day), toDay(day) + 1).length) throw new HttpError(400, "invalid_input", "There is no visit on that date.");
    if (noShow) {
      const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
      if (day > utcToZoned(Date.now(), tz).date) throw new HttpError(400, "invalid_input", "A visit can be marked as a no-show on its day or later.");
      if (chargeFee !== false) {
        const fees = (await db.query<{ c: number; full: boolean }>("SELECT no_show_fee_cents AS c, no_show_full_price AS full FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
        fee = fees.full ? await visitPrice(db, m.businessId, row) : fees.c;
      }
      ({ kept, refunded } = await markMissed({ db, crypto, stripe }, { businessId: m.businessId, userId: m.userId, row, day, today: utcToZoned(Date.now(), tz).date, feeCents: fee, charge: chargeFee !== false }));
    } else {
      await unmarkMissed(db, row.id, day);
    }
    await recordAudit(db, {
      action: noShow ? "appointment.no_show" : "appointment.no_show_undo", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip,
      metadata: { date: day, feeCents: fee, depositKeptCents: kept, depositRefundedCents: refunded ?? 0 },
    });
    return { ok: true, feeCents: Math.max(0, fee - kept), depositKeptCents: kept, depositRefundedCents: refunded ?? 0, depositRefundFailed: refunded === null };
  });

  /**
   * Stops a repeating series after a date. This is the ONLY way a series without
   * an end stops: a person has to choose it.
   */
  app.post<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/stop", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    if (!row.recurrence) throw new HttpError(400, "invalid_input", "This appointment does not repeat.");
    const { lastDate } = z.object({ lastDate: date }).parse(req.body);
    if (toDay(lastDate) < toDay(row.start_date)) {
      await db.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [row.id]);
    } else {
      const recurrence: Recurrence = { ...row.recurrence, end: { type: "until", date: lastDate } };
      checkSchedule({ ...toSchedule(row), recurrence });
      await db.query("UPDATE appointments SET recurrence = $2 WHERE id = $1", [row.id, recurrence]);
    }
    await recordAudit(db, { action: "appointment.stop_series", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip, metadata: { lastDate } });
    return { ok: true };
  });

  /** A change to who a visit is with or its service: both must be this business's, and the new person must be allowed to see the client. */
  async function checkVisitChange(businessId: string, row: AppointmentRow, staffUserId: string, serviceId: string | null) {
    if (staffUserId === row.staff_user_id && serviceId === row.service_id) return;
    await assertBelongs(businessId, staffUserId, row.client_id, serviceId);
    if (staffUserId !== row.staff_user_id) await requireShared(businessId, staffUserId, row.client_id);
  }

  /** The same service stays where it was booked; a different one goes where that service happens. */
  async function placeAfterChange(businessId: string, row: AppointmentRow, serviceId: string | null) {
    const place = serviceId === row.service_id ? row.place : await servicePlace(db, serviceId);
    const addressId = place === row.place ? row.address_id : place === "client" && (await addressesOn(db, businessId)) ? await mainAddress(db, row.client_id) : null;
    return { place, addressId };
  }

  /**
   * Moves one visit to another date or time, and (owner, 2026-12-25) changes its service, length or who it's with
   * in the same step; the series keeps its rhythm.
   */
  app.post<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/move", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    const b = z
      .object({
        date, newDate: date, newStartMinute: z.number().int(), allowOutsideHours: z.boolean().optional(), roomId: uuid.nullable().optional(), emailClient: z.boolean().optional(),
        /** Left out: as they were. */
        serviceId: uuid.nullable().optional(), durationMinutes: z.number().int().optional(), staffUserId: uuid.optional(),
      })
      .parse(req.body);
    const schedule = toSchedule(row);
    if (!occurrenceDays(schedule, toDay(b.date), toDay(b.date) + 1).length) throw new HttpError(400, "invalid_input", "There is no visit on that date.");
    const staffUserId = b.staffUserId ?? row.staff_user_id;
    const serviceId = b.serviceId === undefined ? row.service_id : b.serviceId;
    const durationMinutes = b.durationMinutes ?? row.duration_minutes;
    const moved: Schedule = { startDate: b.newDate, startMinute: b.newStartMinute, durationMinutes, recurrence: null };
    checkSchedule(moved);
    await checkVisitChange(m.businessId, row, staffUserId, serviceId);
    const { place, addressId } = await placeAfterChange(m.businessId, row, serviceId);
    const sameDay = b.newDate === b.date;
    const id = await inTransaction(db, async (c) => {
      // Free the original slot first, so a small shift within the same visit is allowed.
      if (row.recurrence) await c.query("UPDATE appointments SET skip_dates = array_append(skip_dates, $2) WHERE id = $1", [row.id, b.date]);
      else await c.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [row.id]);
      const conflicts = await conflictsFor(c, m.businessId, staffUserId, row.client_id, moved);
      if (conflicts.length) throw conflictError(conflicts);
      if (!b.allowOutsideHours) {
        const problem = await availabilityProblem(c, m.businessId, staffUserId, moved);
        if (problem) throw problem;
      }
      const roomId = await assignRoom(c, m.businessId, { serviceId, schedule: moved, want: b.roomId, prefer: row.room_id });
      // A one-time visit that stays on its day is changed where it is, so its note, receipt, forms and invoice stay with it.
      if (sameDay && !row.recurrence) {
        await c.query(
          `UPDATE appointments SET cancelled_at = NULL, staff_user_id = $2, service_id = $3, start_minute = $4, duration_minutes = $5, room_id = $6, address_id = $7, place = $8 WHERE id = $1`,
          [row.id, staffUserId, serviceId, b.newStartMinute, durationMinutes, roomId, addressId, place],
        );
        // A reminder already sent gave the old time: let the new time have its own.
        if (b.newStartMinute !== row.start_minute) {
          for (const log of ["email_log", "text_log"]) await c.query(`UPDATE ${log} SET appointment_id = NULL WHERE appointment_id = $1 AND visit_date = $2 AND kind = 'reminder'`, [row.id, b.date]);
        }
        return row.id;
      }
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO appointments (business_id, staff_user_id, client_id, service_id, start_date, start_minute, duration_minutes, created_by, room_id, address_id, place)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [m.businessId, staffUserId, row.client_id, serviceId, b.newDate, b.newStartMinute, durationMinutes, m.userId, roomId, addressId, place],
      );
      const newId = rows[0]!.id;
      await moveDeposit(c, { appointmentId: row.id, date: b.date }, { appointmentId: newId, date: b.newDate });
      await moveMakeup(c, { appointmentId: row.id }, { appointmentId: newId, date: b.newDate });
      // One visit of a series, still on its day: what was already recorded for it goes along (signed notes and finished forms are locked, and stay).
      if (sameDay) {
        const to = [row.id, newId, b.date];
        for (const t of ["sales", "booking_deposits", "invoice_lines", "visit_outcomes", "lesson_visits"]) await c.query(`UPDATE ${t} SET appointment_id = $2 WHERE appointment_id = $1 AND visit_date = $3`, to);
        await c.query("UPDATE soap_notes SET appointment_id = $2 WHERE appointment_id = $1 AND visit_date = $3 AND signed_at IS NULL", to);
        await c.query("UPDATE training_visits SET appointment_id = $2 WHERE appointment_id = $1 AND visit_date = $3 AND finished_at IS NULL", to);
      }
      return newId;
    });
    await recordAudit(db, {
      action: "appointment.move_visit", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip,
      metadata: { newAppointmentId: id, serviceChanged: serviceId !== row.service_id, lengthChanged: durationMinutes !== row.duration_minutes, staffChanged: staffUserId !== row.staff_user_id },
    });
    await opened(m.businessId, row, b.date);
    const clientEmail = await emailClientAboutVisit(db, crypto, {
      kind: "moved", businessId: m.businessId, appointmentId: id, clientId: row.client_id, staffUserId,
      date: b.newDate, minute: b.newStartMinute, durationMinutes, lengthChanged: durationMinutes !== row.duration_minutes, publicUrl, send: b.emailClient !== false,
    });
    return reply.status(201).send({ id, clientEmail });
  });

  /**
   * Changes a repeating series from a date forward (time, length, pattern, staff
   * or service). Visits before that date stay exactly as they were; the series
   * keeps going forever unless it already had an end. Every future date of the
   * new rule is checked for double-booking, and both steps succeed or neither does.
   */
  app.post<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/change-from", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    if (!row.recurrence) throw new HttpError(400, "invalid_input", "This appointment does not repeat. Move it instead.");
    const b = z
      .object({
        fromDate: date,
        startMinute: z.number().int(),
        durationMinutes: z.number().int(),
        staffUserId: uuid.optional(),
        serviceId: uuid.nullable().optional(),
        recurrence: recurrenceSchema.optional(),
        allowOutsideHours: z.boolean().optional(),
        /** A room chosen by the person; otherwise the same room if free, else another. */
        roomId: uuid.nullable().optional(),
        emailClient: z.boolean().optional(),
      })
      .parse(req.body);
    const old = toSchedule(row);
    const fromN = toDay(b.fromDate);
    const startN = toDay(row.start_date);
    if (fromN < startN) throw new HttpError(400, "invalid_input", "Choose a date on or after the first visit.");
    const oldLast = lastDay(old);
    if (oldLast !== null && fromN > oldLast) throw new HttpError(400, "invalid_input", "This series has already ended by that date.");

    // Keep the original end. A count of visits carries over as the visits still to come.
    let end: Recurrence["end"] = row.recurrence.end;
    if (end.type === "count") {
      const before = occurrenceDays({ ...old, skipDates: [] }, startN, fromN).length;
      end = { type: "count", count: Math.max(1, end.count - before) };
    }
    const recurrence = (b.recurrence ?? { ...row.recurrence, end }) as Recurrence;
    const staffUserId = b.staffUserId ?? row.staff_user_id;
    const serviceId = b.serviceId === undefined ? row.service_id : b.serviceId;
    const next: Schedule = {
      startDate: b.fromDate,
      startMinute: b.startMinute,
      durationMinutes: b.durationMinutes,
      recurrence,
      skipDates: row.skip_dates.filter((d) => toDay(d) >= fromN),
    };
    checkSchedule(next);
    await assertBelongs(m.businessId, staffUserId, row.client_id, serviceId);
    await checkVisitChange(m.businessId, row, staffUserId, serviceId);
    const { place, addressId } = await placeAfterChange(m.businessId, row, serviceId);

    const id = await inTransaction(db, async (c) => {
      if (fromN === startN) {
        await c.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [row.id]);
      } else {
        const keptSkips = row.skip_dates.filter((d) => toDay(d) < fromN);
        await c.query("UPDATE appointments SET recurrence = $2, skip_dates = $3 WHERE id = $1", [
          row.id,
          { ...row.recurrence, end: { type: "until", date: fromDay(fromN - 1) } },
          keptSkips,
        ]);
      }
      const conflicts = await conflictsFor(c, m.businessId, staffUserId, row.client_id, next);
      if (conflicts.length) throw conflictError(conflicts);
      if (!b.allowOutsideHours) {
        const problem = await availabilityProblem(c, m.businessId, staffUserId, next);
        if (problem) throw problem;
      }
      const roomId = await assignRoom(c, m.businessId, { serviceId, schedule: next, want: b.roomId, prefer: row.room_id });
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO appointments (business_id, staff_user_id, client_id, service_id, start_date, start_minute, duration_minutes, recurrence, skip_dates, created_by, room_id, address_id, place)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [m.businessId, staffUserId, row.client_id, serviceId, b.fromDate, b.startMinute, b.durationMinutes, recurrence, next.skipDates, m.userId, roomId, addressId, place],
      );
      return rows[0]!.id;
    });
    await recordAudit(db, { action: "appointment.change_series", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip, metadata: { newAppointmentId: id, fromDate: b.fromDate } });
    // The client hears of the first visit at the new time (owner, 2026-12-21).
    const clientEmail = await emailClientAboutVisit(db, crypto, {
      kind: "moved", businessId: m.businessId, appointmentId: id, clientId: row.client_id, staffUserId,
      date: firstVisitDate(b.fromDate, b.startMinute, b.durationMinutes, recurrence, next.skipDates), minute: b.startMinute, durationMinutes: b.durationMinutes, lengthChanged: b.durationMinutes !== row.duration_minutes, publicUrl, send: b.emailClient !== false,
    });
    return reply.status(201).send({ id, summary: describeSchedule(next), clientEmail });
  });

  /** Cancels a whole series or one-time appointment. */
  app.delete<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const row = await loadAppointment(m, req.params.appointmentId);
    const { emailClient } = z.object({ emailClient: z.boolean().optional() }).parse(req.body ?? {});
    // The next visit still to come, for the client's email (none when it's all in the past).
    const todayN = toDay(await todayOf(m.businessId));
    const nextN = occurrenceDays(toSchedule(row), todayN, todayN + 400)[0];
    await db.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [row.id]);
    // Online deposits on it go back to the card.
    const today = await todayOf(m.businessId);
    for (const d of (await db.query<{ visit_date: string }>("SELECT visit_date FROM booking_deposits WHERE appointment_id = $1 AND status = 'paid'", [row.id])).rows) {
      await refundDeposit(db, crypto, stripe, { appointmentId: row.id, visitDate: d.visit_date, userId: m.userId, today });
    }
    await recordAudit(db, { action: "appointment.cancel_all", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: row.id, ip: req.ip });
    // A one-time visit frees its time; a whole series is too many dates to offer at once.
    const offered = row.recurrence ? 0 : await opened(m.businessId, row, row.start_date);
    const clientEmail =
      nextN === undefined
        ? null
        : await emailClientAboutVisit(db, crypto, {
            kind: "cancelled", businessId: m.businessId, appointmentId: row.id, clientId: row.client_id, staffUserId: row.staff_user_id,
            date: fromDay(nextN), minute: row.start_minute, durationMinutes: row.duration_minutes, publicUrl, send: emailClient !== false,
          });
    return { ok: true, waitlistOffered: offered, clientEmail };
  });

  // ---- Online booking ----------------------------------------------------------------
  notifyOpening = registerBooking(app, { db, crypto, stripe, createAppointment, conflictsFor, conflictError, availabilityProblem, inTransaction, publicUrl, bookingLimit, textingAvailable });
}
