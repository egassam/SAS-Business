import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  MAX_CANCEL_HOURS,
  MAX_CLASSES_BOOKED,
  MAX_CLASS_DAYS_AHEAD,
  addDays,
  brandPalette,
  can,
  classDates,
  classSchedule,
  describeClassTime,
  findConflicts,
  formatMinute,
  mayEnter,
  memberBookingProblem,
  minutesUntil,
  pastCancelCutoff,
  spotsLeft,
  surchargeLabel,
  utcToZoned,
  validateClass,
  type LateAction,
  type PlanClasses,
  type Schedule,
  type Weekday,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { classBlocks, dayBefore } from "../class-times.js";
import { grantProvider, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import { syncSale } from "../ledger.js";
import type { Db } from "../db.js";
import { classEmail, mailSettings, sendMail } from "../email.js";
import { publicBase } from "../intake-links.js";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { loadSurcharge, quoteView, surchargeForCard, surchargeRefused } from "../surcharge.js";
import { memberLink } from "./membership-billing.js";
import { ACCOUNT_COLS, catchUp, statusOf, type AccountRow, type PlanRow } from "./memberships.js";

/**
 * Group classes (owner, 2026-12-11). See packages/core/src/classes.ts for the owner's answers.
 *
 * - Classes repeat weekly; a date becomes a `class_sessions` row when someone books it or it is changed
 *   (a substitute instructor, another room or time) or cancelled by the gym.
 * - Instructors and rooms are never double-booked: a class is checked against appointments and other
 *   classes, and appointments are checked against classes (class-times.ts).
 * - Members book from their own page (or staff book them); drop-ins book on the public class page and pay by
 *   card (the business's Stripe) or at the desk. A full class takes a waitlist; a spot that opens goes to the
 *   next person, who is emailed. Members can't cancel themselves within the owner's hours before class; staff
 *   can, as a late cancel. Late cancels and no-shows cost a fee or use up a visit (the owner's choice).
 * - Attending (and a late cancel or no-show set to use a visit) counts as a visit where the plan says so.
 *
 * Client names are encrypted; every read and change is audited with ids only. Emails leave out the class's
 * name where HIPAA applies. Stripe gets amounts and our ids only.
 */

type Q = Pick<PoolClient, "query">;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const ctoken = z.string().regex(/^ctoken_[A-Za-z0-9]+$/);
const LINK_TOKEN = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/, "This link is not complete. Open it again from your email.");
const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
const feeName = (bps: number) => (bps ? surchargeLabel(bps) : "Credit card surcharge");
/** Statuses that hold a spot (a card payment being made holds it for 30 minutes). */
const TAKES_SPOT = `(cb.status IN ('booked','attended') OR (cb.status = 'paying' AND cb.created_at > now() - interval '30 minutes'))`;
const ACTIVE = ["paying", "booked", "waitlist", "attended"];

export interface ClassRow {
  id: string; business_id: string; name: string; description: string; instructor_user_id: string; room_id: string | null; weekdays: number[]; start_minute: number;
  duration_minutes: number; capacity: number; dropin_cents: number; starts_on: string; ends_on: string | null;
}
const CLASS_COLS = "id, business_id, name, description, instructor_user_id, room_id, weekdays, start_minute, duration_minutes, capacity, dropin_cents, starts_on, ends_on";

interface SessionRow { id: string; class_id: string; class_date: string; instructor_user_id: string | null; room_id: string | null; start_minute: number | null; cancelled_at: Date | null }

interface BookingRow {
  id: string; business_id: string; session_id: string; client_id: string; account_id: string | null; member_id: string | null; kind: "member" | "dropin"; status: string;
  uses_visit: boolean; price_cents: number; pay: "none" | "card" | "desk"; payment_intent_id: string | null; fee_bps: number; fee_cents: number; sale_id: string | null;
  refunded_at: Date | null; checkin_id: string | null; charge_id: string | null; created_at: Date;
}

interface Settings {
  name: string; display_name: string | null; timezone: string; hipaa: boolean; booking_slug: string | null; member_grace_days: number;
  class_cancel_hours: number; class_late_action: LateAction; class_late_fee_cents: number; class_days_ahead: number; class_max_booked: number; classes_online: boolean;
  stripe_publishable_key: string | null; stripe_secret_enc: string | null; brand_color: string | null; logo_mime: string | null; logo_version: number; contact_phone: string | null;
}

const asInput = (c: ClassRow) => ({ weekdays: c.weekdays as Weekday[], startMinute: c.start_minute, durationMinutes: c.duration_minutes, startsOn: c.starts_on, endsOn: c.ends_on });

/** A date's start time, instructor and room: the class's, unless that date was changed. */
const effective = (c: ClassRow, s?: Pick<SessionRow, "instructor_user_id" | "room_id" | "start_minute"> | null) => ({
  startMinute: s?.start_minute ?? c.start_minute,
  instructorId: s?.instructor_user_id ?? c.instructor_user_id,
  roomId: s?.room_id ?? c.room_id,
});

async function settingsOf(q: Q, businessId: string): Promise<Settings> {
  return (
    await q.query<Settings>(
      `SELECT name, display_name, timezone, hipaa, booking_slug, member_grace_days, class_cancel_hours, class_late_action, class_late_fee_cents, class_days_ahead,
              class_max_booked, classes_online, stripe_publishable_key, stripe_secret_enc, brand_color, logo_mime, logo_version, contact_phone
         FROM businesses WHERE id = $1`,
      [businessId],
    )
  ).rows[0]!;
}

const nowIn = (tz: string) => utcToZoned(Date.now(), tz);

async function inTx<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

/**
 * Checks a class time (the weekly series, or one date) against appointments and other classes of the
 * instructor and in the room. Locks both calendars for the transaction.
 */
async function clashProblem(c: Q, businessId: string, o: { schedule: Schedule; instructorId: string; roomId: string | null; excludeClassId?: string; excludeSession?: { classId: string; date: string } }): Promise<string | null> {
  for (const key of [`staff:${o.instructorId}`, `rooms:${businessId}`].sort()) await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
  const from = dayBefore(o.schedule.startDate);
  const appts = (
    await c.query<{ staff_user_id: string; room_id: string | null; start_date: string; start_minute: number; duration_minutes: number; recurrence: Schedule["recurrence"]; skip_dates: string[] }>(
      `SELECT staff_user_id, room_id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments
        WHERE business_id = $1 AND cancelled_at IS NULL AND (staff_user_id = $2 OR ($3::uuid IS NOT NULL AND room_id = $3)) AND ${mayOccurOnOrAfter("", 4)}`,
      [businessId, o.instructorId, o.roomId, from],
    )
  ).rows;
  for (const a of appts) {
    const hit = findConflicts(o.schedule, { startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, 1)[0];
    if (hit) return a.staff_user_id === o.instructorId ? `The instructor has an appointment at that time on ${hit.date}.` : `The room is booked for an appointment at that time on ${hit.date}.`;
  }
  const blocks = await classBlocks(c, businessId, from, { excludeClassId: o.excludeClassId, excludeSession: o.excludeSession });
  for (const blk of blocks) {
    if (blk.staffUserId !== o.instructorId && !(o.roomId && blk.roomId === o.roomId)) continue;
    const hit = findConflicts(o.schedule, blk.schedule, 1)[0];
    if (hit) return blk.staffUserId === o.instructorId ? `The instructor teaches ${blk.name} at that time on ${hit.date}.` : `The room has ${blk.name} at that time on ${hit.date}.`;
  }
  return null;
}

/** The date's session row (made if needed), locked for the transaction. 404 when the class doesn't meet that day. */
async function ensureSession(c: Q, businessId: string, cls: ClassRow, day: string): Promise<SessionRow> {
  if (!classDates(asInput(cls), day, day).length) throw new HttpError(404, "not_found", "This class doesn't meet on that day.");
  await c.query("INSERT INTO class_sessions (business_id, class_id, class_date) VALUES ($1,$2,$3) ON CONFLICT (class_id, class_date) DO NOTHING", [businessId, cls.id, day]);
  return (
    await c.query<SessionRow>(
      "SELECT id, class_id, class_date, instructor_user_id, room_id, start_minute, cancelled_at FROM class_sessions WHERE class_id = $1 AND class_date = $2 FOR UPDATE",
      [cls.id, day],
    )
  ).rows[0]!;
}

async function classOf(q: Q, businessId: string, classId: string): Promise<ClassRow> {
  if (!z.uuid().safeParse(classId).success) throw new HttpError(404, "not_found", "No such class.");
  const c = (await q.query<ClassRow>(`SELECT ${CLASS_COLS} FROM gym_classes WHERE id = $1 AND business_id = $2`, [classId, businessId])).rows[0];
  if (!c) throw new HttpError(404, "not_found", "No such class.");
  return c;
}

const takenSpots = async (q: Q, sessionId: string): Promise<number> =>
  (await q.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM class_bookings cb WHERE cb.session_id = $1 AND ${TAKES_SPOT}`, [sessionId])).rows[0]!.n;

/** A member's membership, plan and where it stands. */
async function memberContext(q: Q, businessId: string, memberId: string, today: string, graceDays: number) {
  const mm = (await q.query<{ id: string; account_id: string; client_id: string }>(
    "SELECT id, account_id, client_id FROM membership_members WHERE id = $1 AND business_id = $2 AND removed_at IS NULL",
    [memberId, businessId],
  )).rows[0];
  if (!mm) throw new HttpError(404, "not_found", "No such member.");
  await catchUp(q, businessId, today, mm.account_id);
  const a = (await q.query<AccountRow>(`SELECT ${ACCOUNT_COLS} FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id WHERE a.id = $1`, [mm.account_id])).rows[0]!;
  const plan = (await q.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1", [a.plan_id])).rows[0]!;
  const status = await statusOf(q, a, today, graceDays);
  return { mm, account: a, plan, status };
}

/** Whether a member's classes use one of their plan's monthly visits. */
const usesVisit = (plan: Pick<PlanRow, "classes" | "access">) => plan.classes === "visit" && plan.access === "visits";

/** Visits left in a month after visits made and classes booked that will use one (null: no limit). */
async function visitsLeft(q: Q, memberId: string, plan: PlanRow, month: string, excludeBookingId?: string): Promise<number | null> {
  if (!usesVisit(plan)) return null;
  const used = (await q.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1 AND to_char(visit_date, 'YYYY-MM') = $2", [memberId, month])).rows[0]!.n;
  const ahead = (
    await q.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id
        WHERE cb.member_id = $1 AND cb.status = 'booked' AND cb.uses_visit AND cb.checkin_id IS NULL AND left(s.class_date, 7) = $2 AND ($3::uuid IS NULL OR cb.id <> $3)`,
      [memberId, month, excludeBookingId ?? null],
    )
  ).rows[0]!.n;
  return plan.visits_per_month! - used - ahead;
}

/** A member's classes booked (or waiting) from today on. */
async function upcomingCount(q: Q, memberId: string, today: string, excludeBookingId?: string): Promise<number> {
  return (
    await q.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id
        WHERE cb.member_id = $1 AND cb.status IN ('booked','waitlist') AND s.class_date >= $2 AND ($3::uuid IS NULL OR cb.id <> $3)`,
      [memberId, today, excludeBookingId ?? null],
    )
  ).rows[0]!.n;
}

/** Why a member can't have this class (null: they can). */
async function memberProblem(q: Q, s: Settings, ctx: Awaited<ReturnType<typeof memberContext>>, day: string, startMinute: number, excludeBookingId?: string) {
  const now = nowIn(s.timezone);
  return memberBookingProblem({
    planClasses: ctx.plan.classes as PlanClasses,
    mayEnter: mayEnter(ctx.status),
    classDate: day,
    startMinute,
    now,
    rules: { daysAhead: s.class_days_ahead, maxBooked: s.class_max_booked },
    upcomingBooked: await upcomingCount(q, ctx.mm.id, now.date, excludeBookingId),
    visitsLeft: await visitsLeft(q, ctx.mm.id, ctx.plan, day.slice(0, 7), excludeBookingId),
  });
}

/** Counts a visit for a class booking (attended, or a late cancel / no-show set to use one). */
async function countVisit(q: Q, b: BookingRow, day: string, actorUserId: string | null): Promise<void> {
  if (!b.account_id || !b.member_id || b.checkin_id) return;
  const id = (
    await q.query<{ id: string }>(
      "INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date, overridden, created_by, class_booking_id) VALUES ($1,$2,$3,$4,$5,false,$6,$7) RETURNING id",
      [b.business_id, b.account_id, b.member_id, b.client_id, day, actorUserId, b.id],
    )
  ).rows[0]!.id;
  await q.query("UPDATE class_bookings SET checkin_id = $2 WHERE id = $1", [b.id, id]);
}

/** The owner's late-cancel / no-show rule for a member's booking: a fee on the membership, or a visit used. */
async function applyLateRule(q: Q, s: Settings, b: BookingRow, day: string, actorUserId: string | null): Promise<"fee" | "visit" | null> {
  if (b.kind !== "member" || !b.account_id) return null;
  if (s.class_late_action === "fee" && s.class_late_fee_cents > 0) {
    const today = nowIn(s.timezone).date;
    const id = (
      await q.query<{ id: string }>(
        "INSERT INTO membership_charges (business_id, account_id, kind, due_date, cents, taxable) VALUES ($1,$2,'class_fee',$3,$4,false) RETURNING id",
        [b.business_id, b.account_id, today, s.class_late_fee_cents],
      )
    ).rows[0]!.id;
    await q.query("UPDATE class_bookings SET charge_id = $2 WHERE id = $1", [b.id, id]);
    return "fee";
  }
  if (s.class_late_action === "visit") {
    const plan = (await q.query<{ access: string }>("SELECT p.access FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id WHERE a.id = $1", [b.account_id])).rows[0];
    if (plan?.access === "visits") {
      await countVisit(q, b, day, actorUserId);
      return "visit";
    }
  }
  return null;
}

/**
 * Gives open spots to the waitlist, oldest first, until the class is full. A member who can't have the class
 * any more (membership frozen, out of visits) is taken off the waitlist. Drop-ins who get a spot pay at the
 * desk. Nothing is given once the class has started. Returns the bookings that got a spot (to email).
 */
async function fillSpots(q: Q, s: Settings, cls: ClassRow, session: SessionRow): Promise<string[]> {
  const got: string[] = [];
  if (session.cancelled_at) return got;
  const start = effective(cls, session).startMinute;
  const now = nowIn(s.timezone);
  if (minutesUntil(session.class_date, start, now) <= 0) return got;
  for (let guard = 0; guard < 500; guard++) {
    if ((await takenSpots(q, session.id)) >= cls.capacity) break;
    const next = (await q.query<BookingRow>("SELECT * FROM class_bookings WHERE session_id = $1 AND status = 'waitlist' ORDER BY created_at, id LIMIT 1", [session.id])).rows[0];
    if (!next) break;
    if (next.kind === "member" && next.member_id) {
      const ctx = await memberContext(q, next.business_id, next.member_id, now.date, s.member_grace_days).catch(() => null);
      const problem = ctx ? await memberProblem(q, { ...s, class_max_booked: 0 }, ctx, session.class_date, start, next.id) : "gone";
      if (problem) {
        await q.query("UPDATE class_bookings SET status = 'cancelled', changed_at = now() WHERE id = $1", [next.id]);
        continue;
      }
      await q.query("UPDATE class_bookings SET status = 'booked', uses_visit = $2, changed_at = now() WHERE id = $1", [next.id, usesVisit(ctx!.plan)]);
    } else {
      await q.query("UPDATE class_bookings SET status = 'booked', pay = $2, changed_at = now() WHERE id = $1", [next.id, next.price_cents > 0 ? "desk" : "none"]);
    }
    got.push(next.id);
  }
  return got;
}

/** Finds the drop-in's client by email (among the owner's clients) or adds them. */
async function dropinClient(c: Q, crypto: FieldCrypto, businessId: string, p: { name: string; email: string; phone: string }): Promise<string> {
  const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [businessId])).rows[0]!.user_id;
  const email = p.email.trim().toLowerCase();
  const onFile = (await c.query<{ id: string; email_enc: string | null }>(`SELECT c.id, c.email_enc FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`, [businessId, owner])).rows;
  const match = onFile.find((x) => x.email_enc && crypto.decrypt(x.email_enc).trim().toLowerCase() === email);
  if (match) return match.id;
  const id = (
    await c.query<{ id: string }>("INSERT INTO clients (business_id, name_enc, phone_enc, email_enc) VALUES ($1,$2,$3,$4) RETURNING id", [
      businessId, crypto.encrypt(p.name.trim()), crypto.encrypt(p.phone.trim()), crypto.encrypt(email),
    ])
  ).rows[0]!.id;
  await grantProvider(c, businessId, id, owner, "booking", null);
  return id;
}

export async function registerClasses(app: FastifyInstance, { db, crypto, stripe, publicUrl }: { db: Db; crypto: FieldCrypto; stripe: StripeApi; publicUrl?: string }): Promise<void> {
  /** Booking, rosters and check-in need sales:write; changing classes and settings is the owner's (business:manage). */
  async function staff(req: FastifyRequest, businessId: string, need: "sell" | "manage") {
    const m = await requireMembership(db, req, businessId, null);
    if (!(need === "manage" ? can(m.role, "business:manage") : can(m.role, "sales:write"))) throw new HttpError(403, "forbidden");
    return m;
  }

  async function instructors(businessId: string) {
    const rows = (
      await db.query<{ id: string; name_enc: string }>(
        "SELECT u.id, u.name_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk') ORDER BY m.created_at",
        [businessId],
      )
    ).rows;
    return rows.map((r) => ({ id: r.id, name: crypto.decrypt(r.name_enc) }));
  }
  const rooms = async (businessId: string) => (await db.query<{ id: string; name: string }>("SELECT id, name FROM rooms WHERE business_id = $1 AND active ORDER BY position, created_at", [businessId])).rows;

  // ---- Emails ------------------------------------------------------------------------------
  /** The private link to a drop-in's booking (made the first time). */
  async function dropinLink(q: Q, businessId: string, bookingId: string): Promise<string | null> {
    const base = await publicBase(db, businessId, publicUrl);
    const row = (await q.query<{ link_token_enc: string | null }>("SELECT link_token_enc FROM class_bookings WHERE id = $1", [bookingId])).rows[0];
    let token = row?.link_token_enc ? crypto.decrypt(row.link_token_enc) : null;
    if (!token) {
      token = randomBytes(32).toString("base64url");
      await q.query("UPDATE class_bookings SET link_token_enc = $2, link_token_lookup = $3 WHERE id = $1", [bookingId, crypto.encrypt(token), crypto.lookup(token)]);
    }
    return base ? `${base}/class-booking#${token}` : null;
  }

  /** Emails the person booked (best effort, logged). */
  async function emailBooking(bookingId: string, kind: "booked" | "spot" | "cancelled", refundCents = 0): Promise<void> {
    const r = (
      await db.query<{ business_id: string; client_id: string; account_id: string | null; kind: string; pay: string; price_cents: number; email_enc: string | null; name_enc: string; class_id: string; class_date: string }>(
        `SELECT cb.business_id, cb.client_id, cb.account_id, cb.kind, cb.pay, cb.price_cents, c.email_enc, c.name_enc, s.class_id, s.class_date
           FROM class_bookings cb JOIN clients c ON c.id = cb.client_id JOIN class_sessions s ON s.id = cb.session_id WHERE cb.id = $1`,
        [bookingId],
      )
    ).rows[0];
    if (!r) return;
    const to = r.email_enc ? crypto.decrypt(r.email_enc).trim() : "";
    const mail = await mailSettings(db, crypto, r.business_id);
    if (!to || !mail) return;
    const s = await settingsOf(db, r.business_id);
    const cls = await classOf(db, r.business_id, r.class_id);
    const session = (await db.query<SessionRow>("SELECT * FROM class_sessions WHERE class_id = $1 AND class_date = $2", [r.class_id, r.class_date])).rows[0];
    const link =
      kind === "cancelled"
        ? r.kind === "member" && r.account_id ? await memberLink(db, crypto, r.business_id, r.account_id, publicUrl) : s.classes_online && s.booking_slug ? `${await publicBase(db, r.business_id, publicUrl)}/book-class/${s.booking_slug}` : null
        : r.kind === "member" && r.account_id ? await memberLink(db, crypto, r.business_id, r.account_id, publicUrl) : await dropinLink(db, r.business_id, bookingId);
    const msg = classEmail(kind, {
      name: crypto.decrypt(r.name_enc), business: s.display_name || s.name, className: s.hipaa ? null : cls.name, date: r.class_date, minute: effective(cls, session).startMinute,
      link, refundCents, paidAtDesk: r.kind === "dropin" && r.pay === "desk" && r.price_cents > 0,
    });
    const log = (
      await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, status, attempts) VALUES ($1,$2,$3,'sending',1) RETURNING id", [
        r.business_id, kind === "booked" ? "class_booked" : kind === "spot" ? "class_spot" : "class_cancelled", r.client_id,
      ])
    ).rows[0]!.id;
    try {
      await sendMail(mail, to, msg.subject, msg.text, msg.html);
      await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    } catch {
      await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
    }
  }
  const emailAll = async (ids: string[], kind: "booked" | "spot" | "cancelled") => {
    for (const id of ids) await emailBooking(id, kind).catch(() => {});
  };

  /** Refunds a drop-in's card payment through Stripe and records it on the sale (once). False if Stripe refused. */
  async function refundCard(bookingId: string, actorUserId: string | null): Promise<boolean> {
    const b = (await db.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1", [bookingId])).rows[0];
    if (!b || b.pay !== "card" || !b.payment_intent_id || !b.sale_id || b.refunded_at) return true;
    const s = await settingsOf(db, b.business_id);
    if (!s.stripe_secret_enc) return false;
    try {
      await stripe.refund(crypto.decrypt(s.stripe_secret_enc), { paymentIntentId: b.payment_intent_id, orderId: b.id, idempotencyKey: `class-refund-${b.id}` });
    } catch (err) {
      if (!(err instanceof StripeError && err.code === "charge_already_refunded")) {
        await recordAudit(db, { action: "class.refund", outcome: "failure", actorUserId, businessId: b.business_id, resourceType: "class_booking", resourceId: b.id });
        return false;
      }
    }
    const total = b.price_cents + b.fee_cents;
    await inTx(db, async (c) => {
      const r = await c.query("UPDATE class_bookings SET refunded_at = now() WHERE id = $1 AND refunded_at IS NULL", [b.id]);
      if (!r.rowCount) return;
      const owner = actorUserId ?? (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [b.business_id])).rows[0]!.user_id;
      await c.query("INSERT INTO sale_refunds (sale_id, method, amount_cents, reason_enc, refund_date, created_by) VALUES ($1,'card_online',$2,$3,$4,$5)", [
        b.sale_id, total, crypto.encrypt("Class drop-in refunded through Stripe"), nowIn(s.timezone).date, owner,
      ]);
      if (b.sale_id) await syncSale(c, crypto, b.business_id, b.sale_id, actorUserId);
    });
    await recordAudit(db, { action: "class.refund", outcome: "success", actorUserId, businessId: b.business_id, resourceType: "class_booking", resourceId: b.id, metadata: { amountCents: total } });
    return true;
  }

  // ---- Settings -------------------------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/classes/settings", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const s = await settingsOf(db, m.businessId);
    return {
      cancelHours: s.class_cancel_hours, lateAction: s.class_late_action, lateFeeCents: s.class_late_fee_cents, daysAhead: s.class_days_ahead, maxBooked: s.class_max_booked,
      online: s.classes_online, publicPath: s.booking_slug ? `/book-class/${s.booking_slug}` : null, cardPayments: !!(s.stripe_secret_enc && s.stripe_publishable_key),
      instructors: await instructors(m.businessId), rooms: await rooms(m.businessId), canManage: can(m.role, "business:manage"),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/classes/settings", async (req) => {
    const m = await staff(req, req.params.id, "manage");
    const b = z
      .object({
        cancelHours: z.number().int().min(0).max(MAX_CANCEL_HOURS),
        lateAction: z.enum(["none", "fee", "visit"]),
        lateFeeCents: z.number().int().min(0).max(100_000),
        daysAhead: z.number().int().min(1).max(MAX_CLASS_DAYS_AHEAD),
        maxBooked: z.number().int().min(0).max(MAX_CLASSES_BOOKED),
        online: z.boolean(),
      })
      .parse(req.body);
    if (b.lateAction === "fee" && b.lateFeeCents <= 0) throw new HttpError(400, "invalid_input", "Enter the fee for a late cancel or no-show.");
    if (b.online && !(await settingsOf(db, m.businessId)).booking_slug) throw new HttpError(400, "invalid_input", "Turn on online booking first: the class page uses its web address.");
    await db.query(
      "UPDATE businesses SET class_cancel_hours = $2, class_late_action = $3, class_late_fee_cents = $4, class_days_ahead = $5, class_max_booked = $6, classes_online = $7 WHERE id = $1",
      [m.businessId, b.cancelHours, b.lateAction, b.lateAction === "fee" ? b.lateFeeCents : 0, b.daysAhead, b.maxBooked, b.online],
    );
    await recordAudit(db, { action: "class.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { ...b } });
    return { ok: true };
  });

  // ---- Classes --------------------------------------------------------------------------------
  const classBody = z.object({
    name: z.string().trim().min(1, "Name the class.").max(80),
    description: z.string().trim().max(1000).default(""),
    instructorUserId: z.uuid({ message: "Choose the instructor." }),
    roomId: z.uuid().nullable().default(null),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day of the week.").max(7),
    startMinute: z.number().int().min(0).max(1439),
    durationMinutes: z.number().int().min(5).max(720),
    capacity: z.number().int().min(1).max(500),
    dropinCents: z.number().int().min(0).max(1_000_000),
    startsOn: date,
    endsOn: date.nullable().default(null),
  });

  async function checkPeople(businessId: string, instructorId: string, roomId: string | null) {
    if (!(await instructors(businessId)).some((i) => i.id === instructorId)) throw new HttpError(400, "invalid_input", "Choose an instructor from your team.");
    if (roomId && !(await rooms(businessId)).some((r) => r.id === roomId)) throw new HttpError(400, "invalid_input", "Choose one of your rooms.");
  }

  const classOut = (c: ClassRow, names: Map<string, string>, roomNames: Map<string, string>) => ({
    id: c.id, name: c.name, description: c.description, instructorUserId: c.instructor_user_id, instructor: names.get(c.instructor_user_id) ?? "", roomId: c.room_id,
    room: c.room_id ? roomNames.get(c.room_id) ?? "" : "", weekdays: c.weekdays, startMinute: c.start_minute, durationMinutes: c.duration_minutes, capacity: c.capacity,
    dropinCents: c.dropin_cents, startsOn: c.starts_on, endsOn: c.ends_on, when: describeClassTime(asInput(c)),
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/classes", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const s = await settingsOf(db, m.businessId);
    const today = nowIn(s.timezone).date;
    const rows = (await db.query<ClassRow>(`SELECT ${CLASS_COLS} FROM gym_classes WHERE business_id = $1 ORDER BY lower(name), start_minute`, [m.businessId])).rows;
    const names = new Map((await instructors(m.businessId)).map((i) => [i.id, i.name]));
    const roomNames = new Map((await rooms(m.businessId)).map((r) => [r.id, r.name]));
    return { today, classes: rows.map((c) => ({ ...classOut(c, names, roomNames), ended: !!c.ends_on && c.ends_on < today })) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/classes", async (req, reply) => {
    const m = await staff(req, req.params.id, "manage");
    const b = classBody.parse(req.body);
    const problem = validateClass({ ...b, weekdays: b.weekdays as Weekday[] });
    if (problem) throw new HttpError(400, "invalid_input", problem);
    await checkPeople(m.businessId, b.instructorUserId, b.roomId);
    const id = await inTx(db, async (c) => {
      const clash = await clashProblem(c, m.businessId, { schedule: classSchedule({ ...b, weekdays: b.weekdays as Weekday[] }), instructorId: b.instructorUserId, roomId: b.roomId });
      if (clash) throw new HttpError(409, "conflict", `${clash} Choose another time, instructor or room.`);
      return (
        await c.query<{ id: string }>(
          `INSERT INTO gym_classes (business_id, name, description, instructor_user_id, room_id, weekdays, start_minute, duration_minutes, capacity, dropin_cents, starts_on, ends_on, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
          [m.businessId, b.name, b.description, b.instructorUserId, b.roomId, [...new Set(b.weekdays)].sort(), b.startMinute, b.durationMinutes, b.capacity, b.dropinCents, b.startsOn, b.endsOn, m.userId],
        )
      ).rows[0]!.id;
    });
    await recordAudit(db, { action: "class.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  /**
   * Changes a class from now on. Dates people are booked on can't be dropped by a change of days or an
   * earlier last date: cancel those dates first (everyone is emailed and given back what they paid).
   */
  app.put<{ Params: { id: string; classId: string } }>("/api/businesses/:id/classes/:classId", async (req) => {
    const m = await staff(req, req.params.id, "manage");
    const old = await classOf(db, m.businessId, req.params.classId);
    const b = classBody.parse(req.body);
    const problem = validateClass({ ...b, weekdays: b.weekdays as Weekday[] });
    if (problem) throw new HttpError(400, "invalid_input", problem);
    await checkPeople(m.businessId, b.instructorUserId, b.roomId);
    const s = await settingsOf(db, m.businessId);
    const today = nowIn(s.timezone).date;
    await inTx(db, async (c) => {
      const next = { ...b, weekdays: b.weekdays as Weekday[] };
      const booked = (
        await c.query<{ class_date: string }>(
          `SELECT DISTINCT s.class_date FROM class_sessions s JOIN class_bookings cb ON cb.session_id = s.id
            WHERE s.class_id = $1 AND s.class_date >= $2 AND s.cancelled_at IS NULL AND cb.status IN ('paying','booked','waitlist') ORDER BY s.class_date`,
          [old.id, today],
        )
      ).rows.map((r) => r.class_date);
      const dropped = booked.find((d) => !classDates(next, d, d).length);
      if (dropped) throw new HttpError(409, "booked_dates", `People are booked on ${dropped}, which this change would remove. Cancel that date first, then make the change.`);
      if (booked.length && b.startMinute !== old.start_minute) {
        throw new HttpError(409, "booked_dates", `People are booked from ${booked[0]}. Change the time for single dates instead, or cancel those dates first.`);
      }
      const fromDate = b.startsOn > today ? b.startsOn : today;
      const clash = await clashProblem(c, m.businessId, { schedule: classSchedule({ ...next, startsOn: fromDate }), instructorId: b.instructorUserId, roomId: b.roomId, excludeClassId: old.id });
      if (clash) throw new HttpError(409, "conflict", `${clash} Choose another time, instructor or room.`);
      await c.query(
        `UPDATE gym_classes SET name = $3, description = $4, instructor_user_id = $5, room_id = $6, weekdays = $7, start_minute = $8, duration_minutes = $9, capacity = $10,
           dropin_cents = $11, starts_on = $12, ends_on = $13 WHERE id = $1 AND business_id = $2`,
        [old.id, m.businessId, b.name, b.description, b.instructorUserId, b.roomId, [...new Set(b.weekdays)].sort(), b.startMinute, b.durationMinutes, b.capacity, b.dropinCents,
          old.starts_on < today && b.startsOn !== old.starts_on && b.startsOn < today ? old.starts_on : b.startsOn, b.endsOn],
      );
    });
    // A bigger class may have room for people waiting.
    if (b.capacity > old.capacity) {
      const fresh = await classOf(db, m.businessId, old.id);
      const sessions = (await db.query<SessionRow>("SELECT * FROM class_sessions WHERE class_id = $1 AND class_date >= $2 AND cancelled_at IS NULL", [old.id, today])).rows;
      for (const sess of sessions) {
        const got = await inTx(db, async (c) => {
          const locked = (await c.query<SessionRow>("SELECT * FROM class_sessions WHERE id = $1 FOR UPDATE", [sess.id])).rows[0]!;
          return fillSpots(c, s, fresh, locked);
        });
        await emailAll(got, "spot");
      }
    }
    await recordAudit(db, { action: "class.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: old.id, ip: req.ip });
    return { ok: true };
  });

  /** Deletes a class that nobody ever booked (otherwise set its last date, to keep its history). */
  app.delete<{ Params: { id: string; classId: string } }>("/api/businesses/:id/classes/:classId", async (req) => {
    const m = await staff(req, req.params.id, "manage");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const any = await db.query("SELECT 1 FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id WHERE s.class_id = $1 LIMIT 1", [cls.id]);
    if (any.rowCount) throw new HttpError(409, "has_bookings", "People have booked this class, so it can't be deleted. Set a last date instead.");
    await db.query("DELETE FROM gym_classes WHERE id = $1", [cls.id]);
    await recordAudit(db, { action: "class.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: cls.id, ip: req.ip });
    return { ok: true };
  });

  // ---- The schedule ---------------------------------------------------------------------------
  /** Every class date between two dates, with spots taken and people waiting. */
  async function sessionsBetween(businessId: string, from: string, to: string) {
    const classes = (await db.query<ClassRow>(`SELECT ${CLASS_COLS} FROM gym_classes WHERE business_id = $1 AND starts_on <= $3 AND (ends_on IS NULL OR ends_on >= $2)`, [businessId, from, to])).rows;
    const rows = (
      await db.query<SessionRow & { booked: number; waiting: number }>(
        `SELECT s.id, s.class_id, s.class_date, s.instructor_user_id, s.room_id, s.start_minute, s.cancelled_at,
                (SELECT COUNT(*) FROM class_bookings cb WHERE cb.session_id = s.id AND ${TAKES_SPOT})::int AS booked,
                (SELECT COUNT(*) FROM class_bookings cb WHERE cb.session_id = s.id AND cb.status = 'waitlist')::int AS waiting
           FROM class_sessions s WHERE s.business_id = $1 AND s.class_date BETWEEN $2 AND $3`,
        [businessId, from, to],
      )
    ).rows;
    const out: Array<{ cls: ClassRow; date: string; session: (typeof rows)[number] | null; startMinute: number; instructorId: string; roomId: string | null }> = [];
    for (const c of classes) {
      for (const d of classDates(asInput(c), from, to)) {
        const s = rows.find((r) => r.class_id === c.id && r.class_date === d) ?? null;
        out.push({ cls: c, date: d, session: s, ...effective(c, s) });
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute || a.cls.name.localeCompare(b.cls.name));
  }

  app.get<{ Params: { id: string }; Querystring: { from?: string; days?: string } }>("/api/businesses/:id/class-schedule", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const s = await settingsOf(db, m.businessId);
    const now = nowIn(s.timezone);
    const from = date.safeParse(req.query.from).success ? req.query.from! : now.date;
    const days = Math.min(31, Math.max(1, Number(req.query.days) || 7));
    const to = addDays(from, days - 1);
    const names = new Map((await instructors(m.businessId)).map((i) => [i.id, i.name]));
    const roomNames = new Map((await rooms(m.businessId)).map((r) => [r.id, r.name]));
    const list = await sessionsBetween(m.businessId, from, to);
    return {
      today: now.date, from, to,
      sessions: list.map((x) => ({
        classId: x.cls.id, date: x.date, name: x.cls.name, startMinute: x.startMinute, durationMinutes: x.cls.duration_minutes, capacity: x.cls.capacity,
        instructor: names.get(x.instructorId) ?? "", room: x.roomId ? roomNames.get(x.roomId) ?? "" : "", booked: x.session?.booked ?? 0, waiting: x.session?.waiting ?? 0,
        cancelled: !!x.session?.cancelled_at, changed: !!(x.session && (x.session.instructor_user_id || x.session.room_id || x.session.start_minute !== null)),
        started: minutesUntil(x.date, x.startMinute, now) <= 0,
      })),
    };
  });

  /** One class date: who is booked and waiting (names follow the client privacy rules where HIPAA applies). */
  app.get<{ Params: { id: string; classId: string; date: string } }>("/api/businesses/:id/class-sessions/:classId/:date", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const day = date.parse(req.params.date);
    if (!classDates(asInput(cls), day, day).length) throw new HttpError(404, "not_found", "This class doesn't meet on that day.");
    const s = await settingsOf(db, m.businessId);
    const now = nowIn(s.timezone);
    const session = (await db.query<SessionRow>("SELECT * FROM class_sessions WHERE class_id = $1 AND class_date = $2", [cls.id, day])).rows[0] ?? null;
    const eff = effective(cls, session);
    const people = session
      ? (
          await db.query<BookingRow & { name_enc: string; sees: boolean }>(
            `SELECT cb.*, c.name_enc, (NOT b.hipaa OR ${visibleSql("c", 2)}) AS sees FROM class_bookings cb JOIN clients c ON c.id = cb.client_id JOIN businesses b ON b.id = cb.business_id
              WHERE cb.session_id = $1 AND cb.status NOT IN ('failed') AND NOT (cb.status = 'paying' AND cb.created_at <= now() - interval '30 minutes') ORDER BY cb.created_at, cb.id`,
            [session.id, m.userId],
          )
        ).rows
      : [];
    const names = new Map((await instructors(m.businessId)).map((i) => [i.id, i.name]));
    const roomNames = new Map((await rooms(m.businessId)).map((r) => [r.id, r.name]));
    await recordAudit(db, { action: "class.roster_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: cls.id, ip: req.ip, metadata: { count: people.length } });
    return {
      classId: cls.id, date: day, name: cls.name, description: cls.description, startMinute: eff.startMinute, durationMinutes: cls.duration_minutes, capacity: cls.capacity,
      dropinCents: cls.dropin_cents, instructorUserId: eff.instructorId, instructor: names.get(eff.instructorId) ?? "", roomId: eff.roomId,
      room: eff.roomId ? roomNames.get(eff.roomId) ?? "" : "", cancelled: !!session?.cancelled_at, started: minutesUntil(day, eff.startMinute, now) <= 0,
      pastCutoff: pastCancelCutoff(day, eff.startMinute, now, s.class_cancel_hours), lateAction: s.class_late_action, lateFeeCents: s.class_late_fee_cents,
      booked: people.filter((p) => ["booked", "attended", "paying"].includes(p.status)).length,
      people: people.map((p) => ({
        id: p.id, clientId: p.sees ? p.client_id : null, name: p.sees ? crypto.decrypt(p.name_enc) : "Private client", kind: p.kind, status: p.status, pay: p.pay, priceCents: p.price_cents,
        refunded: !!p.refunded_at, refundDue: p.pay === "card" && !!p.sale_id && !p.refunded_at && ["cancelled", "gym_cancelled"].includes(p.status), feeCharged: !!p.charge_id, visitUsed: !!p.checkin_id,
      })),
    };
  });

  /** Changes one date: a substitute instructor, another room or another start time (checked for clashes). */
  app.put<{ Params: { id: string; classId: string; date: string } }>("/api/businesses/:id/class-sessions/:classId/:date", async (req) => {
    const m = await staff(req, req.params.id, "manage");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const day = date.parse(req.params.date);
    const b = z.object({ instructorUserId: z.uuid(), roomId: z.uuid().nullable(), startMinute: z.number().int().min(0).max(1439) }).parse(req.body);
    if (b.startMinute + cls.duration_minutes > 1440) throw new HttpError(400, "invalid_input", "A class has to end by midnight.");
    await checkPeople(m.businessId, b.instructorUserId, b.roomId);
    const s = await settingsOf(db, m.businessId);
    if (day < nowIn(s.timezone).date) throw new HttpError(400, "invalid_input", "This date has passed.");
    await inTx(db, async (c) => {
      const session = await ensureSession(c, m.businessId, cls, day);
      if (session.cancelled_at) throw new HttpError(409, "cancelled", "This date is cancelled.");
      const clash = await clashProblem(c, m.businessId, {
        schedule: { startDate: day, startMinute: b.startMinute, durationMinutes: cls.duration_minutes, recurrence: null },
        instructorId: b.instructorUserId, roomId: b.roomId, excludeSession: { classId: cls.id, date: day },
      });
      if (clash) throw new HttpError(409, "conflict", `${clash} Choose another time, instructor or room.`);
      await c.query("UPDATE class_sessions SET instructor_user_id = $2, room_id = $3, start_minute = $4 WHERE id = $1", [
        session.id, b.instructorUserId === cls.instructor_user_id ? null : b.instructorUserId, b.roomId === cls.room_id ? null : b.roomId, b.startMinute === cls.start_minute ? null : b.startMinute,
      ]);
    });
    await recordAudit(db, { action: "class.session_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: cls.id, ip: req.ip, metadata: { date: day } });
    return { ok: true };
  });

  /**
   * The gym cancels one date: everyone booked or waiting is emailed, nothing is used up or charged, and
   * drop-ins who paid by card are refunded through Stripe.
   */
  app.post<{ Params: { id: string; classId: string; date: string } }>("/api/businesses/:id/class-sessions/:classId/:date/cancel", async (req) => {
    const m = await staff(req, req.params.id, "manage");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const day = date.parse(req.params.date);
    const s = await settingsOf(db, m.businessId);
    const ids = await inTx(db, async (c) => {
      const session = await ensureSession(c, m.businessId, cls, day);
      if (session.cancelled_at) throw new HttpError(409, "cancelled", "This date is already cancelled.");
      if (day < nowIn(s.timezone).date) throw new HttpError(400, "invalid_input", "This date has passed.");
      const attended = await c.query("SELECT 1 FROM class_bookings WHERE session_id = $1 AND status = 'attended' LIMIT 1", [session.id]);
      if (attended.rowCount) throw new HttpError(409, "attended", "People are already checked in to this class, so it can't be cancelled.");
      await c.query("UPDATE class_sessions SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1", [session.id, m.userId]);
      return (
        await c.query<{ id: string }>(
          "UPDATE class_bookings SET status = 'gym_cancelled', changed_at = now(), changed_by = $2 WHERE session_id = $1 AND status IN ('paying','booked','waitlist') RETURNING id",
          [session.id, m.userId],
        )
      ).rows.map((r) => r.id);
    });
    let refundFailed = 0;
    for (const id of ids) {
      const b = (await db.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1", [id])).rows[0]!;
      const refund = b.pay === "card" && b.sale_id ? b.price_cents + b.fee_cents : 0;
      const ok = await refundCard(id, m.userId);
      if (!ok) refundFailed++;
      await emailBooking(id, "cancelled", ok ? refund : 0).catch(() => {});
    }
    await recordAudit(db, { action: "class.session_cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: cls.id, ip: req.ip, metadata: { date: day, count: ids.length } });
    return { ok: true, told: ids.length, refundFailed };
  });

  /** Brings back a date the gym cancelled (nobody is booked again; they were told it was cancelled). */
  app.post<{ Params: { id: string; classId: string; date: string } }>("/api/businesses/:id/class-sessions/:classId/:date/restore", async (req) => {
    const m = await staff(req, req.params.id, "manage");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const day = date.parse(req.params.date);
    const s = await settingsOf(db, m.businessId);
    if (day < nowIn(s.timezone).date) throw new HttpError(400, "invalid_input", "This date has passed.");
    await inTx(db, async (c) => {
      const session = await ensureSession(c, m.businessId, cls, day);
      if (!session.cancelled_at) return;
      const eff = effective(cls, session);
      const clash = await clashProblem(c, m.businessId, {
        schedule: { startDate: day, startMinute: eff.startMinute, durationMinutes: cls.duration_minutes, recurrence: null },
        instructorId: eff.instructorId, roomId: eff.roomId, excludeSession: { classId: cls.id, date: day },
      });
      if (clash) throw new HttpError(409, "conflict", `${clash}`);
      await c.query("UPDATE class_sessions SET cancelled_at = NULL, cancelled_by = NULL WHERE id = $1", [session.id]);
    });
    await recordAudit(db, { action: "class.session_restore", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: cls.id, ip: req.ip, metadata: { date: day } });
    return { ok: true };
  });

  // ---- Booking ------------------------------------------------------------------------------------
  /**
   * Books a member (or adds them to the waitlist). Returns the booking and whether it is booked or waiting.
   * `override` (staff only): book although the member's plan rules say no (the class must still have room).
   */
  async function bookMember(c: Q, s: Settings, cls: ClassRow, day: string, memberId: string, o: { waitlist: boolean; override: boolean; actorUserId: string | null }) {
    const businessId = cls.business_id;
    const now = nowIn(s.timezone);
    const ctx = await memberContext(c, businessId, memberId, now.date, s.member_grace_days);
    const session = await ensureSession(c, businessId, cls, day);
    if (session.cancelled_at) throw new HttpError(409, "cancelled", "This class is cancelled that day.");
    const eff = effective(cls, session);
    if (minutesUntil(day, eff.startMinute, now) <= 0) throw new HttpError(409, "started", "This class has already started.");
    const mine = await c.query("SELECT 1 FROM class_bookings WHERE session_id = $1 AND client_id = $2 AND status = ANY($3)", [session.id, ctx.mm.client_id, ACTIVE]);
    if (mine.rowCount) throw new HttpError(409, "already_booked", "Already booked (or waiting) for this class.");
    const problem = await memberProblem(c, s, ctx, day, eff.startMinute);
    if (problem && !o.override) throw new HttpError(409, "not_allowed", problem);
    const full = (await takenSpots(c, session.id)) >= cls.capacity;
    if (full && !o.waitlist) throw new HttpError(409, "full", "This class is full. You can join the waitlist.");
    const id = (
      await c.query<{ id: string }>(
        `INSERT INTO class_bookings (business_id, session_id, client_id, account_id, member_id, kind, status, uses_visit, created_by) VALUES ($1,$2,$3,$4,$5,'member',$6,$7,$8) RETURNING id`,
        [businessId, session.id, ctx.mm.client_id, ctx.account.id, ctx.mm.id, full ? "waitlist" : "booked", usesVisit(ctx.plan), o.actorUserId],
      )
    ).rows[0]!.id;
    return { id, status: full ? ("waitlist" as const) : ("booked" as const), sessionId: session.id };
  }

  /** The member (household person) of this client who can book classes, if any. */
  async function memberOfClient(q: Q, businessId: string, clientId: string, today: string) {
    return (
      await q.query<{ id: string }>(
        `SELECT mm.id FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id
          WHERE mm.business_id = $1 AND mm.client_id = $2 AND mm.removed_at IS NULL AND (a.ends_on IS NULL OR a.ends_on >= $3) ORDER BY mm.added_at DESC LIMIT 1`,
        [businessId, clientId, today],
      )
    ).rows[0]?.id ?? null;
  }

  /** Staff book someone: as a member when their plan includes classes (unless `asDropin`), otherwise as a drop-in who pays at the desk. */
  app.post<{ Params: { id: string; classId: string; date: string } }>("/api/businesses/:id/class-sessions/:classId/:date/bookings", async (req, reply) => {
    const m = await staff(req, req.params.id, "sell");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const day = date.parse(req.params.date);
    const b = z.object({ clientId: z.uuid(), waitlist: z.boolean().default(false), override: z.boolean().default(false), asDropin: z.boolean().default(false) }).parse(req.body);
    const seen = await db.query(`SELECT 1 FROM clients c JOIN businesses b ON b.id = c.business_id WHERE c.id = $1 AND c.business_id = $2 AND c.archived_at IS NULL AND (NOT b.hipaa OR ${visibleSql("c", 3)})`, [b.clientId, m.businessId, m.userId]);
    if (!seen.rowCount) throw new HttpError(400, "invalid_input", "Choose a client from this business.");
    const s = await settingsOf(db, m.businessId);
    const today = nowIn(s.timezone).date;
    const memberId = b.asDropin ? null : await memberOfClient(db, m.businessId, b.clientId, today);
    let classes: PlanClasses = "none";
    if (memberId) classes = (await db.query<{ classes: PlanClasses }>("SELECT p.classes FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id JOIN membership_plans p ON p.id = a.plan_id WHERE mm.id = $1", [memberId])).rows[0]!.classes;
    const out = await inTx(db, async (c) => {
      if (memberId && classes !== "none") return { ...(await bookMember(c, s, cls, day, memberId, { waitlist: b.waitlist, override: b.override, actorUserId: m.userId })), kind: "member" as const };
      const session = await ensureSession(c, m.businessId, cls, day);
      if (session.cancelled_at) throw new HttpError(409, "cancelled", "This class is cancelled that day.");
      const mine = await c.query("SELECT 1 FROM class_bookings WHERE session_id = $1 AND client_id = $2 AND status = ANY($3)", [session.id, b.clientId, ACTIVE]);
      if (mine.rowCount) throw new HttpError(409, "already_booked", "Already booked (or waiting) for this class.");
      const full = (await takenSpots(c, session.id)) >= cls.capacity;
      if (full && !b.waitlist) throw new HttpError(409, "full", "This class is full. You can add them to the waitlist.");
      const id = (
        await c.query<{ id: string }>(
          "INSERT INTO class_bookings (business_id, session_id, client_id, kind, status, price_cents, pay, created_by) VALUES ($1,$2,$3,'dropin',$4,$5,$6,$7) RETURNING id",
          [m.businessId, session.id, b.clientId, full ? "waitlist" : "booked", cls.dropin_cents, cls.dropin_cents > 0 ? "desk" : "none", m.userId],
        )
      ).rows[0]!.id;
      return { id, status: full ? ("waitlist" as const) : ("booked" as const), kind: "dropin" as const };
    });
    await recordAudit(db, { action: "class.book", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "class_booking", resourceId: out.id, ip: req.ip, metadata: { kind: out.kind, status: out.status, override: b.override } });
    if (out.status === "booked") await emailBooking(out.id, "booked").catch(() => {});
    return reply.status(201).send({ id: out.id, status: out.status, kind: out.kind });
  });

  /**
   * Cancels a booking and gives the spot to the waitlist. `late`: a late cancel (the owner's fee or visit rule
   * applies, unless `waive`). A drop-in who paid by card is refunded on a normal cancel, not on a late one.
   */
  async function cancelBooking(b: BookingRow, o: { late: boolean; waive: boolean; actorUserId: string | null }) {
    const s = await settingsOf(db, b.business_id);
    const result = await inTx(db, async (c) => {
      const locked = (await c.query<SessionRow>("SELECT * FROM class_sessions WHERE id = $1 FOR UPDATE", [b.session_id])).rows[0]!;
      const fresh = (await c.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1 FOR UPDATE", [b.id])).rows[0]!;
      if (!["booked", "waitlist", "paying"].includes(fresh.status)) throw new HttpError(409, "not_booked", "This booking isn't active.");
      const cls = (await c.query<ClassRow>(`SELECT ${CLASS_COLS} FROM gym_classes WHERE id = $1`, [locked.class_id])).rows[0]!;
      const late = o.late && fresh.status === "booked";
      await c.query("UPDATE class_bookings SET status = $2, changed_at = now(), changed_by = $3 WHERE id = $1", [b.id, late ? "late_cancel" : "cancelled", o.actorUserId]);
      const rule = late && !o.waive ? await applyLateRule(c, s, fresh, locked.class_date, o.actorUserId) : null;
      const got = await fillSpots(c, s, cls, locked);
      return { late, rule, got, refund: !late && fresh.pay === "card" && !!fresh.sale_id };
    });
    if (result.refund) await refundCard(b.id, o.actorUserId);
    await emailAll(result.got, "spot");
    return result;
  }

  async function staffBooking(m: { businessId: string }, bookingId: string): Promise<BookingRow> {
    if (!z.uuid().safeParse(bookingId).success) throw new HttpError(404, "not_found");
    const b = (await db.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1 AND business_id = $2", [bookingId, m.businessId])).rows[0];
    if (!b) throw new HttpError(404, "not_found");
    return b;
  }

  /** What staff do with a booking: cancel (or late cancel), check in, mark a no-show, undo, or retry a refund. */
  app.post<{ Params: { id: string; bookingId: string; action: string } }>("/api/businesses/:id/class-bookings/:bookingId/:action", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const action = z.enum(["cancel", "late-cancel", "attended", "no-show", "undo", "refund"]).parse(req.params.action);
    const body = z.object({ waive: z.boolean().default(false) }).parse(req.body ?? {});
    const b = await staffBooking(m, req.params.bookingId);
    const s = await settingsOf(db, m.businessId);
    let out: Record<string, unknown> = { ok: true };
    if (action === "cancel" || action === "late-cancel") {
      const r = await cancelBooking(b, { late: action === "late-cancel", waive: body.waive, actorUserId: m.userId });
      out = { ok: true, rule: r.rule, gaveSpot: r.got.length };
    } else if (action === "refund") {
      if (!(await refundCard(b.id, m.userId))) throw new HttpError(502, "stripe_refused", "Stripe didn't refund it. Check the payment in your Stripe account, then try again.");
    } else {
      await inTx(db, async (c) => {
        const session = (await c.query<SessionRow>("SELECT * FROM class_sessions WHERE id = $1 FOR UPDATE", [b.session_id])).rows[0]!;
        const fresh = (await c.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1 FOR UPDATE", [b.id])).rows[0]!;
        if (session.cancelled_at) throw new HttpError(409, "cancelled", "This class was cancelled.");
        if (action === "attended") {
          if (!["booked", "no_show"].includes(fresh.status)) throw new HttpError(409, "not_booked", "Only people booked for the class can be checked in.");
          if (fresh.status === "no_show") await undoPenalty(c, fresh);
          await c.query("UPDATE class_bookings SET status = 'attended', changed_at = now(), changed_by = $2 WHERE id = $1", [b.id, m.userId]);
          if (fresh.uses_visit) await countVisit(c, { ...fresh, checkin_id: null }, session.class_date, m.userId);
        } else if (action === "no-show") {
          if (!["booked", "attended"].includes(fresh.status)) throw new HttpError(409, "not_booked", "Only people booked for the class can be marked as a no-show.");
          const cls = (await c.query<ClassRow>(`SELECT ${CLASS_COLS} FROM gym_classes WHERE id = $1`, [session.class_id])).rows[0]!;
          if (minutesUntil(session.class_date, effective(cls, session).startMinute, nowIn(s.timezone)) > 0) throw new HttpError(409, "not_started", "The class hasn't started yet.");
          if (fresh.status === "attended") await undoPenalty(c, fresh);
          await c.query("UPDATE class_bookings SET status = 'no_show', changed_at = now(), changed_by = $2 WHERE id = $1", [b.id, m.userId]);
          if (!body.waive) await applyLateRule(c, s, { ...fresh, checkin_id: null, charge_id: null }, session.class_date, m.userId);
        } else {
          // Undo: back to booked (a late cancel only while the class still has room), with any visit or unpaid fee taken off.
          if (!["attended", "no_show", "late_cancel"].includes(fresh.status)) throw new HttpError(409, "not_undoable", "There's nothing to undo.");
          if (fresh.status === "late_cancel") {
            const cls = (await c.query<ClassRow>(`SELECT ${CLASS_COLS} FROM gym_classes WHERE id = $1`, [session.class_id])).rows[0]!;
            if ((await takenSpots(c, session.id)) >= cls.capacity) throw new HttpError(409, "full", "The spot was given to someone else.");
          }
          await undoPenalty(c, fresh);
          await c.query("UPDATE class_bookings SET status = 'booked', changed_at = now(), changed_by = $2 WHERE id = $1", [b.id, m.userId]);
        }
      });
    }
    await recordAudit(db, { action: `class.${action}`, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "class_booking", resourceId: b.id, ip: req.ip, metadata: { waive: body.waive } });
    return out;
  });

  /** Takes off a visit counted and an unpaid fee added for a booking. */
  async function undoPenalty(c: Q, b: BookingRow): Promise<void> {
    if (b.checkin_id) await c.query("DELETE FROM membership_checkins WHERE id = $1", [b.checkin_id]);
    if (b.charge_id) await c.query("UPDATE membership_charges SET status = 'waived', closed_at = now() WHERE id = $1 AND status = 'due'", [b.charge_id]);
    await c.query("UPDATE class_bookings SET checkin_id = NULL, charge_id = NULL WHERE id = $1", [b.id]);
  }

  /** After class: everyone still marked booked is a no-show (with the owner's fee or visit rule). */
  app.post<{ Params: { id: string; classId: string; date: string } }>("/api/businesses/:id/class-sessions/:classId/:date/no-shows", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const cls = await classOf(db, m.businessId, req.params.classId);
    const day = date.parse(req.params.date);
    const s = await settingsOf(db, m.businessId);
    const n = await inTx(db, async (c) => {
      const session = await ensureSession(c, m.businessId, cls, day);
      if (minutesUntil(day, effective(cls, session).startMinute, nowIn(s.timezone)) > 0) throw new HttpError(409, "not_started", "The class hasn't started yet.");
      const rest = (await c.query<BookingRow>("SELECT * FROM class_bookings WHERE session_id = $1 AND status = 'booked'", [session.id])).rows;
      for (const b of rest) {
        await c.query("UPDATE class_bookings SET status = 'no_show', changed_at = now(), changed_by = $2 WHERE id = $1", [b.id, m.userId]);
        await applyLateRule(c, s, b, day, m.userId);
      }
      // Nobody left waiting gets a spot now.
      await c.query("UPDATE class_bookings SET status = 'cancelled', changed_at = now() WHERE session_id = $1 AND status = 'waitlist'", [session.id]);
      return rest.length;
    });
    await recordAudit(db, { action: "class.no_shows", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gym_class", resourceId: cls.id, ip: req.ip, metadata: { date: day, count: n } });
    return { ok: true, count: n };
  });

  // ---- Members, from their own page -------------------------------------------------------------
  async function accountByToken(token: string) {
    const t = LINK_TOKEN.parse(token);
    const a = (
      await db.query<{ id: string; business_id: string }>(
        "SELECT a.id, a.business_id FROM member_accounts a JOIN businesses b ON b.id = a.business_id WHERE a.link_token_lookup = ANY($1) AND b.closed_at IS NULL",
        [crypto.lookups(t)],
      )
    ).rows[0];
    if (!a) throw new HttpError(404, "not_found", "This link doesn't work anymore. Ask the front desk for a new one.");
    return a;
  }
  const tokenBody = z.object({ token: z.string().max(100) });

  /** Classes the member's household can book, with each person's bookings. */
  app.post("/api/member/classes", limit(30), async (req) => {
    const { token } = tokenBody.parse(req.body);
    const a = await accountByToken(token);
    const s = await settingsOf(db, a.business_id);
    const now = nowIn(s.timezone);
    const plan = (await db.query<PlanRow>("SELECT p.* FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id WHERE a.id = $1", [a.id])).rows[0]!;
    const people = (await db.query<{ id: string; client_id: string }>("SELECT id, client_id FROM membership_members WHERE account_id = $1 AND removed_at IS NULL ORDER BY added_at", [a.id])).rows;
    const anyClasses = (await db.query("SELECT 1 FROM gym_classes WHERE business_id = $1 LIMIT 1", [a.business_id])).rowCount;
    if (!anyClasses) return { offered: false };
    const list = (await sessionsBetween(a.business_id, now.date, addDays(now.date, s.class_days_ahead))).filter((x) => !x.session?.cancelled_at && minutesUntil(x.date, x.startMinute, now) > 0);
    const mine = (
      await db.query<{ id: string; member_id: string; status: string; class_id: string; class_date: string }>(
        `SELECT cb.id, cb.member_id, cb.status, s.class_id, s.class_date FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id
          WHERE cb.account_id = $1 AND cb.status IN ('booked','waitlist') AND s.class_date >= $2`,
        [a.id, now.date],
      )
    ).rows;
    const names = new Map((await instructors(a.business_id)).map((i) => [i.id, i.name.split(" ")[0] ?? ""]));
    await recordAudit(db, { action: "class.member_view", outcome: "success", actorUserId: null, businessId: a.business_id, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return {
      offered: true,
      included: plan.classes !== "none",
      usesVisit: usesVisit(plan),
      cancelHours: s.class_cancel_hours,
      lateAction: s.class_late_action,
      lateFeeCents: s.class_late_fee_cents,
      maxBooked: s.class_max_booked,
      daysAhead: s.class_days_ahead,
      people: people.map((p) => p.id),
      sessions: list.map((x) => ({
        classId: x.cls.id, date: x.date, name: x.cls.name, description: x.cls.description, startMinute: x.startMinute, durationMinutes: x.cls.duration_minutes,
        instructor: names.get(x.instructorId) ?? "", spotsLeft: spotsLeft(x.cls.capacity, x.session?.booked ?? 0), waiting: x.session?.waiting ?? 0,
        pastCutoff: pastCancelCutoff(x.date, x.startMinute, now, s.class_cancel_hours),
        bookings: mine.filter((b) => b.class_id === x.cls.id && b.class_date === x.date).map((b) => ({ id: b.id, memberId: b.member_id, status: b.status })),
      })),
    };
  });

  app.post("/api/member/classes/book", limit(20), async (req) => {
    const b = tokenBody.extend({ memberId: z.uuid({ message: "Choose who is coming." }), classId: z.uuid(), date, waitlist: z.boolean().default(false) }).parse(req.body);
    const a = await accountByToken(b.token);
    const mm = await db.query("SELECT 1 FROM membership_members WHERE id = $1 AND account_id = $2 AND removed_at IS NULL", [b.memberId, a.id]);
    if (!mm.rowCount) throw new HttpError(400, "invalid_input", "Choose who is coming.");
    const cls = await classOf(db, a.business_id, b.classId);
    const s = await settingsOf(db, a.business_id);
    const out = await inTx(db, (c) => bookMember(c, s, cls, b.date, b.memberId, { waitlist: b.waitlist, override: false, actorUserId: null }));
    await recordAudit(db, { action: "class.book", outcome: "success", actorUserId: null, businessId: a.business_id, resourceType: "class_booking", resourceId: out.id, ip: req.ip, metadata: { kind: "member", status: out.status, by: "member" } });
    if (out.status === "booked") await emailBooking(out.id, "booked").catch(() => {});
    return { id: out.id, status: out.status };
  });

  /** A member cancels from their page: not within the owner's hours before class (they call the gym then). */
  app.post("/api/member/classes/cancel", limit(20), async (req) => {
    const b = tokenBody.extend({ bookingId: z.uuid() }).parse(req.body);
    const a = await accountByToken(b.token);
    const row = (await db.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1 AND account_id = $2", [b.bookingId, a.id])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    const s = await settingsOf(db, a.business_id);
    const session = (await db.query<SessionRow>("SELECT * FROM class_sessions WHERE id = $1", [row.session_id])).rows[0]!;
    const cls = await classOf(db, a.business_id, session.class_id);
    if (row.status === "booked" && pastCancelCutoff(session.class_date, effective(cls, session).startMinute, nowIn(s.timezone), s.class_cancel_hours)) {
      throw new HttpError(409, "past_cutoff", `It's less than ${s.class_cancel_hours} hour${s.class_cancel_hours === 1 ? "" : "s"} before class, so it can't be cancelled here. Please call the front desk.`);
    }
    await cancelBooking(row, { late: false, waive: false, actorUserId: null });
    await recordAudit(db, { action: "class.cancel", outcome: "success", actorUserId: null, businessId: a.business_id, resourceType: "class_booking", resourceId: row.id, ip: req.ip, metadata: { by: "member" } });
    return { ok: true };
  });

  // ---- The public class page (drop-ins) ------------------------------------------------------------
  async function publicBusiness(slug: string) {
    const b = (await db.query<{ id: string }>("SELECT id FROM businesses WHERE booking_slug = $1 AND classes_online AND closed_at IS NULL", [slug])).rows[0];
    if (!b) throw new HttpError(404, "not_found", "This class page isn't available.");
    return { id: b.id, s: await settingsOf(db, b.id) };
  }

  app.get<{ Params: { slug: string } }>("/api/classes/:slug", async (req) => {
    const { id, s } = await publicBusiness(req.params.slug);
    const now = nowIn(s.timezone);
    const list = (await sessionsBetween(id, now.date, addDays(now.date, s.class_days_ahead))).filter((x) => !x.session?.cancelled_at && minutesUntil(x.date, x.startMinute, now) > 0);
    const names = new Map((await instructors(id)).map((i) => [i.id, i.name.split(" ")[0] ?? ""]));
    const surcharge = await loadSurcharge(db, id);
    return {
      name: s.display_name || s.name,
      palette: s.brand_color ? brandPalette(s.brand_color) : null,
      logoUrl: s.logo_mime ? `/api/book/${req.params.slug}/logo?v=${s.logo_version}` : null,
      phone: s.contact_phone ?? "",
      today: now.date,
      cancelHours: s.class_cancel_hours,
      cardPayments: !!(s.stripe_secret_enc && s.stripe_publishable_key),
      publishableKey: s.stripe_publishable_key ?? null,
      feeBps: surcharge.bpsToday,
      surchargeNotice: surcharge.notice,
      joinPath: `/join/${req.params.slug}`,
      sessions: list.map((x) => ({
        classId: x.cls.id, date: x.date, name: x.cls.name, description: x.cls.description, startMinute: x.startMinute, durationMinutes: x.cls.duration_minutes,
        instructor: names.get(x.instructorId) ?? "", spotsLeft: spotsLeft(x.cls.capacity, x.session?.booked ?? 0), priceCents: x.cls.dropin_cents,
        time: formatMinute(x.startMinute),
      })),
    };
  });

  const dropinBody = z.object({
    classId: z.uuid(),
    date,
    name: z.string().trim().min(2, "Enter your name.").max(120),
    email: z.email({ message: "Enter your email." }).max(200),
    phone: z.string().trim().max(40).default(""),
    waitlist: z.boolean().default(false),
    confirmationTokenId: ctoken.optional(),
  });

  /** The credit card surcharge for the card typed in. */
  app.post<{ Params: { slug: string } }>("/api/classes/:slug/quote", limit(30), async (req) => {
    const { id, s } = await publicBusiness(req.params.slug);
    const b = z.object({ classId: z.uuid(), confirmationTokenId: ctoken }).parse(req.body);
    const cls = await classOf(db, id, b.classId);
    if (!s.stripe_secret_enc) throw new HttpError(400, "no_stripe", "Card payments aren't set up here.");
    const bps = (await loadSurcharge(db, id)).bpsToday;
    const fee = await surchargeForCard(stripe, crypto.decrypt(s.stripe_secret_enc), b.confirmationTokenId, cls.dropin_cents, bps);
    return quoteView(cls.dropin_cents, fee, bps);
  });

  type Paid = { status: "booked" | "waitlist"; link: string | null; payAtDesk: boolean } | { status: "action"; bookingId: string; clientSecret: string } | { status: "failed"; message: string };

  /** A drop-in books: free classes and waitlists right away; paid classes by card when the business takes cards, otherwise paid at the desk. */
  app.post<{ Params: { slug: string } }>("/api/classes/:slug/book", limit(10), async (req): Promise<Paid> => {
    const { id, s } = await publicBusiness(req.params.slug);
    const b = dropinBody.parse(req.body);
    const cls = await classOf(db, id, b.classId);
    const now = nowIn(s.timezone);
    if (b.date > addDays(now.date, s.class_days_ahead)) throw new HttpError(400, "invalid_input", `Classes can be booked up to ${s.class_days_ahead} days ahead.`);
    const takesCards = !!(s.stripe_secret_enc && s.stripe_publishable_key);
    const bps = (await loadSurcharge(db, id)).bpsToday;
    let feeCents = 0;
    const booking = await inTx(db, async (c) => {
      const session = await ensureSession(c, id, cls, b.date);
      if (session.cancelled_at) throw new HttpError(409, "cancelled", "This class is cancelled that day.");
      if (minutesUntil(b.date, effective(cls, session).startMinute, now) <= 0) throw new HttpError(409, "started", "This class has already started.");
      const clientId = await dropinClient(c, crypto, id, b);
      const mine = await c.query("SELECT 1 FROM class_bookings WHERE session_id = $1 AND client_id = $2 AND status = ANY($3)", [session.id, clientId, ACTIVE]);
      if (mine.rowCount) throw new HttpError(409, "already_booked", "You're already booked (or waiting) for this class.");
      const full = (await takenSpots(c, session.id)) >= cls.capacity;
      if (full && !b.waitlist) throw new HttpError(409, "full", "This class is full. You can join the waitlist.");
      const byCard = !full && cls.dropin_cents > 0 && takesCards;
      if (byCard && !b.confirmationTokenId) throw new HttpError(400, "invalid_input", "Enter your card to pay for the class.");
      if (byCard) feeCents = await surchargeForCard(stripe, crypto.decrypt(s.stripe_secret_enc!), b.confirmationTokenId!, cls.dropin_cents, bps);
      const status = full ? "waitlist" : byCard ? "paying" : "booked";
      const pay = byCard ? "card" : cls.dropin_cents > 0 ? "desk" : "none";
      const bookingId = (
        await c.query<{ id: string }>(
          "INSERT INTO class_bookings (business_id, session_id, client_id, kind, status, price_cents, pay, fee_bps, fee_cents) VALUES ($1,$2,$3,'dropin',$4,$5,$6,$7,$8) RETURNING id",
          [id, session.id, clientId, status, cls.dropin_cents, pay, byCard ? bps : 0, feeCents],
        )
      ).rows[0]!.id;
      return { id: bookingId, status, byCard };
    });
    await recordAudit(db, { action: "class.book", outcome: "success", actorUserId: null, businessId: id, resourceType: "class_booking", resourceId: booking.id, ip: req.ip, metadata: { kind: "dropin", status: booking.status } });
    if (!booking.byCard) {
      const link = await dropinLink(db, id, booking.id);
      if (booking.status === "booked") await emailBooking(booking.id, "booked").catch(() => {});
      return { status: booking.status as "booked" | "waitlist", link, payAtDesk: cls.dropin_cents > 0 && booking.status === "booked" };
    }
    let intent: StripeIntent;
    try {
      intent = await stripe.charge(crypto.decrypt(s.stripe_secret_enc!), {
        amountCents: cls.dropin_cents + feeCents, confirmationTokenId: b.confirmationTokenId!, returnUrl: `${(await publicBase(db, id, publicUrl)) ?? ""}/book-class/${req.params.slug}?booking=${booking.id}`,
        orderId: booking.id, idempotencyKey: `class-${booking.id}`, surchargeCents: feeCents,
      });
    } catch (err) {
      await db.query("UPDATE class_bookings SET status = 'failed' WHERE id = $1", [booking.id]);
      const refused = surchargeRefused(err, feeCents);
      if (refused) throw refused;
      if (err instanceof StripeError && err.type === "card_error") return { status: "failed", message: err.message || "The card was declined. Nothing was charged." };
      throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Nothing was charged. Please try again.");
    }
    await db.query("UPDATE class_bookings SET payment_intent_id = $2 WHERE id = $1", [booking.id, intent.id]);
    return settleDropin(id, booking.id, intent);
  });

  /** After the bank's check (3-D Secure): finishes the booking from Stripe's answer. */
  app.post<{ Params: { slug: string } }>("/api/classes/:slug/finish", limit(20), async (req): Promise<Paid> => {
    const { id, s } = await publicBusiness(req.params.slug);
    const b = z.object({ bookingId: z.uuid() }).parse(req.body);
    const row = (await db.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1 AND business_id = $2 AND pay = 'card'", [b.bookingId, id])).rows[0];
    if (!row?.payment_intent_id || !s.stripe_secret_enc) throw new HttpError(404, "not_found");
    const intent = await stripe.intent(crypto.decrypt(s.stripe_secret_enc), row.payment_intent_id);
    return settleDropin(id, row.id, intent);
  });

  /** Records the paid drop-in (sale and booking), exactly once. */
  async function settleDropin(businessId: string, bookingId: string, intent: StripeIntent): Promise<Paid> {
    if (intent.status === "requires_action" || intent.status === "processing") return { status: "action", bookingId, clientSecret: intent.client_secret ?? "" };
    if (intent.status !== "succeeded") {
      await db.query("UPDATE class_bookings SET status = 'failed' WHERE id = $1 AND status = 'paying'", [bookingId]);
      return { status: "failed", message: intent.last_payment_error?.message ?? "The card didn't go through. Nothing was charged." };
    }
    const done = await inTx(db, async (c) => {
      const o = (await c.query<BookingRow>("SELECT * FROM class_bookings WHERE id = $1 AND business_id = $2 FOR UPDATE", [bookingId, businessId])).rows[0]!;
      if (o.sale_id) return false;
      if (intent.id !== o.payment_intent_id || intent.amount !== o.price_cents + o.fee_cents) throw new Error("payment does not match the booking");
      const s = await settingsOf(c, businessId);
      const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [businessId])).rows[0]!.user_id;
      const saleDate = nowIn(s.timezone).date;
      const total = o.price_cents + o.fee_cents;
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${businessId}`]);
      const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [businessId])).rows[0]!.n;
      const saleId = (
        await c.query<{ id: string }>(
          `INSERT INTO sales (business_id, receipt_number, client_id, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
           VALUES ($1,$2,$3,$4,$5,0,0,0,0,0,$6,0,$7) RETURNING id`,
          [businessId, receipt, o.client_id, saleDate, o.price_cents, total, owner],
        )
      ).rows[0]!.id;
      await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,0,'custom',$3,$2,1,false)", [saleId, o.price_cents, crypto.encrypt("Drop-in class (online)")]);
      if (o.fee_cents) await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,1,'surcharge',$3,$2,1,false)", [saleId, o.fee_cents, crypto.encrypt(feeName(o.fee_bps))]);
      await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents, reference_enc) VALUES ($1,'card_online',$2,$3)", [saleId, total, crypto.encrypt(intent.id)]);
      // Paid: the spot is theirs (even if the 30-minute hold ran out while the bank checked).
      await c.query("UPDATE class_bookings SET status = CASE WHEN status IN ('paying','failed') THEN 'booked' ELSE status END, sale_id = $2 WHERE id = $1", [bookingId, saleId]);
      await syncSale(c, crypto, businessId, saleId, null);
      return true;
    });
    const row = (await db.query<{ status: string }>("SELECT status FROM class_bookings WHERE id = $1", [bookingId])).rows[0]!;
    if (done) {
      await recordAudit(db, { action: "class.dropin_pay", outcome: "success", actorUserId: null, businessId, resourceType: "class_booking", resourceId: bookingId });
      // A booking cancelled while the bank checked is refunded right away.
      if (row.status !== "booked") await refundCard(bookingId, null);
      else await emailBooking(bookingId, "booked").catch(() => {});
    }
    return { status: "booked", link: await dropinLink(db, businessId, bookingId), payAtDesk: false };
  }

  /** A drop-in's own booking, from the link in their email. */
  async function bookingByToken(token: string) {
    const t = LINK_TOKEN.parse(token);
    const row = (
      await db.query<BookingRow & { class_id: string; class_date: string }>(
        `SELECT cb.*, s.class_id, s.class_date FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id JOIN businesses b ON b.id = cb.business_id
          WHERE cb.link_token_lookup = ANY($1) AND b.closed_at IS NULL`,
        [crypto.lookups(t)],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, "not_found", "This link doesn't work anymore.");
    return row;
  }

  app.post("/api/class-booking/view", limit(30), async (req) => {
    const { token } = tokenBody.parse(req.body);
    const row = await bookingByToken(token);
    const s = await settingsOf(db, row.business_id);
    const cls = await classOf(db, row.business_id, row.class_id);
    const session = (await db.query<SessionRow>("SELECT * FROM class_sessions WHERE id = $1", [row.session_id])).rows[0]!;
    const eff = effective(cls, session);
    const now = nowIn(s.timezone);
    await recordAudit(db, { action: "class.dropin_view", outcome: "success", actorUserId: null, businessId: row.business_id, resourceType: "class_booking", resourceId: row.id, ip: req.ip });
    return {
      business: s.display_name || s.name, palette: s.brand_color ? brandPalette(s.brand_color) : null, phone: s.contact_phone ?? "",
      className: cls.name, date: row.class_date, startMinute: eff.startMinute, durationMinutes: cls.duration_minutes, status: session.cancelled_at ? "gym_cancelled" : row.status,
      pay: row.pay, priceCents: row.price_cents, paidCents: row.sale_id ? row.price_cents + row.fee_cents : 0, refunded: !!row.refunded_at,
      canCancel: ["booked", "waitlist"].includes(row.status) && !session.cancelled_at && (row.status === "waitlist" || !pastCancelCutoff(row.class_date, eff.startMinute, now, s.class_cancel_hours)),
      cancelHours: s.class_cancel_hours, classesPath: s.classes_online && s.booking_slug ? `/book-class/${s.booking_slug}` : null,
    };
  });

  /** A drop-in cancels before the cutoff: a card payment is refunded in full. */
  app.post("/api/class-booking/cancel", limit(10), async (req) => {
    const { token } = tokenBody.parse(req.body);
    const row = await bookingByToken(token);
    const s = await settingsOf(db, row.business_id);
    const cls = await classOf(db, row.business_id, row.class_id);
    const session = (await db.query<SessionRow>("SELECT * FROM class_sessions WHERE id = $1", [row.session_id])).rows[0]!;
    if (row.status === "booked" && pastCancelCutoff(row.class_date, effective(cls, session).startMinute, nowIn(s.timezone), s.class_cancel_hours)) {
      throw new HttpError(409, "past_cutoff", `It's less than ${s.class_cancel_hours} hour${s.class_cancel_hours === 1 ? "" : "s"} before class, so it can't be cancelled online. Please call.`);
    }
    await cancelBooking(row, { late: false, waive: false, actorUserId: null });
    await recordAudit(db, { action: "class.cancel", outcome: "success", actorUserId: null, businessId: row.business_id, resourceType: "class_booking", resourceId: row.id, ip: req.ip, metadata: { by: "dropin" } });
    const after = (await db.query<{ refunded_at: Date | null }>("SELECT refunded_at FROM class_bookings WHERE id = $1", [row.id])).rows[0]!;
    return { ok: true, refundedCents: after.refunded_at ? row.price_cents + row.fee_cents : 0 };
  });
}
