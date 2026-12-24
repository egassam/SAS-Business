import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { LESSON_ATTENDANCE, LESSON_NOTE_MAX, MISSED_CHOICES, can, lessonNoteEmpty, occurrenceDays, toDay, utcToZoned, type LessonAttendance, type LessonNote, type MissedChoice } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { canSeeClient, requireClient, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { isLessonSql, lessonAt, lessonsOf, lessonsOn, makeupOf, makeupsOwed, noteOf, owedSql, teachesSql, type LessonRow } from "../lessons.js";
import type { PortalSessions } from "../portal-session.js";
import type { StripeApi } from "../stripe.js";
import { markMissed, unmarkMissed, visitPrice } from "../visit-outcomes.js";
import { toSchedule, type AppointmentRow } from "./scheduling.js";

const day = z.iso.date("Choose a date.");
const text = z.string().trim().max(LESSON_NOTE_MAX, "Keep each part to 4,000 letters or fewer.").default("");

/**
 * Tutoring and music lessons (owner, 2026-12-24): attendance, a note and practice after each lesson, and make-up lessons.
 * The front desk marks attendance and never gets the notes; only the student's own teachers and the owner do.
 */
export async function registerLessons(
  app: FastifyInstance,
  { db, crypto, stripe, portal }: { db: Db; crypto: FieldCrypto; stripe: StripeApi; portal: Pick<PortalSessions, "business" | "session"> },
): Promise<void> {
  type P = { Params: { id: string } };
  type Member = Awaited<ReturnType<typeof requireMembership>>;
  const today = async (businessId: string) => utcToZoned(Date.now(), (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone).date;
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");

  /** Whether this person may read and write the student's lesson notes. */
  const teaches = async (m: Member, clientId: string) =>
    can(m.role, "notes:write") && !!(await db.query(`SELECT 1 FROM clients c WHERE c.id = $1 AND c.business_id = $2 AND ${teachesSql("c", 3, m.role)}`, [clientId, m.businessId, m.userId])).rowCount;

  /** One lesson on one day, for someone who may see the student (the owner always may, for the notes). */
  async function visit(m: Member, appointmentId: string, date: string) {
    const row = (
      await db.query<AppointmentRow & { lesson: boolean; service_name: string | null; client_name_enc: string; staff_name_enc: string }>(
        `SELECT a.*, ${isLessonSql("s")} AS lesson, s.name AS service_name, c.name_enc AS client_name_enc, u.name_enc AS staff_name_enc
           FROM appointments a JOIN clients c ON c.id = a.client_id JOIN users u ON u.id = a.staff_user_id LEFT JOIN services s ON s.id = a.service_id
          WHERE a.id = $1 AND a.business_id = $2 AND a.cancelled_at IS NULL`,
        [appointmentId, m.businessId],
      )
    ).rows[0];
    const notes = !!row && (await teaches(m, row.client_id));
    if (!row || !(notes || (await canSeeClient(db, m.businessId, m.userId, row.client_id)))) throw new HttpError(404, "not_found");
    const lesson = await lessonAt(db, row.id, date);
    if (!row.lesson && !lesson) throw new HttpError(404, "not_found", "That visit isn't a lesson.");
    if (!occurrenceDays(toSchedule(row), toDay(date), toDay(date) + 1).length) throw new HttpError(404, "not_found", "There is no lesson on that date.");
    return { row, lesson, notes };
  }

  const started = async (businessId: string, date: string, what: string) => {
    const t = await today(businessId);
    if (date > t) throw new HttpError(400, "invalid_input", `${what} on the day of the lesson or later.`);
    return t;
  };

  /** A lesson as the list shows it. The note only for those who may read it. */
  const listed = (l: LessonRow, notes: boolean) => ({
    id: l.id, appointmentId: l.appointment_id, date: l.visit_date, attendance: l.attendance, missedChoice: l.missed_choice, madeUp: l.made_up, madeUpOn: l.made_up ? l.made_up_on : null,
    teacher: dec(l.teacher_enc).split(" ")[0] ?? "", ...(notes ? { note: l.content_enc ? noteOf(crypto, l) : null, shared: l.shared } : {}),
  });

  // ---- The Lessons page: students, their last lesson, and make-ups owed --------------
  app.get<P>("/api/businesses/:id/lessons", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const seen = can(m.role, "notes:write") ? `(${teachesSql("c", 2, m.role)} OR ${visibleSql("c", 2)})` : visibleSql("c", 2);
    const rows = (
      await db.query<{ id: string; name_enc: string; parent_enc: string | null; last_date: string | null; last_attendance: LessonAttendance | null; last_choice: MissedChoice | null; owed: number }>(
        `SELECT c.id, c.name_enc, p.name_enc AS parent_enc, last.visit_date AS last_date, last.attendance AS last_attendance, last.missed_choice AS last_choice,
                (SELECT COUNT(*)::int FROM lesson_visits l WHERE l.client_id = c.id AND ${owedSql("l")}) AS owed
           FROM clients c LEFT JOIN clients p ON p.id = c.parent_id
           LEFT JOIN LATERAL (SELECT visit_date, attendance, missed_choice FROM lesson_visits l WHERE l.client_id = c.id AND attendance IS NOT NULL ORDER BY visit_date DESC, created_at DESC LIMIT 1) last ON true
          WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${seen}
            AND (EXISTS (SELECT 1 FROM lesson_visits l WHERE l.client_id = c.id) OR EXISTS (SELECT 1 FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.client_id = c.id AND a.cancelled_at IS NULL AND s.lesson))`,
        [m.businessId, m.userId],
      )
    ).rows;
    await recordAudit(db, { action: "lesson.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: rows.length } });
    return {
      students: rows
        .map((r) => ({ id: r.id, name: crypto.decrypt(r.name_enc), parentName: r.parent_enc ? crypto.decrypt(r.parent_enc) : null, last: r.last_date ? { date: r.last_date, attendance: r.last_attendance, missedChoice: r.last_choice } : null, makeupsOwed: r.owed }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      lessonServices: (await db.query("SELECT 1 FROM services WHERE business_id = $1 AND active AND lesson LIMIT 1", [m.businessId])).rowCount! > 0,
    };
  });

  /** One student: every lesson marked, and the notes for those who may read them. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/lessons", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = req.params.clientId;
    if (!z.uuid().safeParse(clientId).success) throw new HttpError(404, "not_found");
    const notes = await teaches(m, clientId);
    if (!notes) await requireClient(db, m, clientId);
    const c = (await db.query<{ name_enc: string }>("SELECT name_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId, m.businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    const lessons = await lessonsOf(db, clientId);
    await recordAudit(db, { action: "lesson.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { notes } });
    return { name: crypto.decrypt(c.name_enc), notes, clientPage: await canSeeClient(db, m.businessId, m.userId, clientId), makeupsOwed: await makeupsOwed(db, clientId), lessons: lessons.map((l) => listed(l, notes)) };
  });

  // ---- One lesson ----------------------------------------------------------------------
  const at = z.object({ appointmentId: z.uuid(), date: day });
  async function answer(m: Member, appointmentId: string, date: string) {
    const v = await visit(m, appointmentId, date);
    const before = v.notes ? (await lessonsOf(db, v.row.client_id)).find((l) => l.visit_date < date && l.content_enc) : undefined;
    return {
      appointmentId, date, startMinute: v.row.start_minute, clientId: v.row.client_id, clientName: crypto.decrypt(v.row.client_name_enc), serviceName: v.row.service_name,
      teacher: crypto.decrypt(v.row.staff_name_enc), repeating: v.row.recurrence !== null, today: await today(m.businessId),
      attendance: v.lesson?.attendance ?? null, missedChoice: v.lesson?.missed_choice ?? null, madeUp: v.lesson?.made_up ?? false,
      priceCents: await visitPrice(db, m.businessId, v.row),
      canMark: can(m.role, "schedule:write"),
      /** Null for the front desk: they never get the notes. */
      note: v.notes ? noteOf(crypto, v.lesson) : null,
      hasNote: v.notes && !!v.lesson?.content_enc,
      shared: v.lesson?.shared ?? false,
      /** What they were asked to practice last time. */
      last: before ? { date: before.visit_date, practice: noteOf(crypto, before).practice, covered: noteOf(crypto, before).covered } : null,
      makeup: await makeupOf(db, appointmentId),
      makeupsOwed: await makeupsOwed(db, v.row.client_id),
    };
  }

  app.get<{ Params: { id: string; appointmentId: string; date: string } }>("/api/businesses/:id/lessons/:appointmentId/:date", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const p = at.safeParse(req.params);
    if (!p.success) throw new HttpError(404, "not_found");
    const v = await answer(m, p.data.appointmentId, p.data.date);
    await recordAudit(db, { action: "lesson.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: v.clientId, ip: req.ip, metadata: { appointmentId: v.appointmentId, date: v.date, notes: v.note !== null } });
    return v;
  });

  async function change(req: FastifyRequest<P>, permission: "schedule:write" | "notes:write") {
    const m = await requireMembership(db, req, req.params.id, permission);
    const p = at.parse(req.body);
    return { m, ...p, v: await visit(m, p.appointmentId, p.date) };
  }
  const audit = (req: FastifyRequest, m: Member, action: string, clientId: string, metadata: Record<string, string | number | boolean | null>) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata });

  /** Came, late or missed. For a missed lesson: charge it, don't, or owe a make-up. Null takes the mark off. */
  app.post<P>("/api/businesses/:id/lessons/attendance", async (req) => {
    const b = z
      .object({
        attendance: z.enum(LESSON_ATTENDANCE.map((a) => a.id) as [LessonAttendance, ...LessonAttendance[]]).nullable(),
        missedChoice: z.enum(MISSED_CHOICES.map((c) => c.id) as [MissedChoice, ...MissedChoice[]]).optional(),
      })
      .refine((v) => v.attendance !== "missed" || !!v.missedChoice, { message: "Choose what happens with the missed lesson.", path: ["missedChoice"] })
      .parse(req.body);
    const { m, appointmentId, date, v } = await change(req, "schedule:write");
    const t = await started(m.businessId, date, "Attendance is marked");
    const choice = b.attendance === "missed" ? b.missedChoice! : null;
    let feeCents = 0;
    let depositRefundFailed = false;
    if (v.lesson?.attendance !== b.attendance || v.lesson?.missed_choice !== choice) {
      await unmarkMissed(db, appointmentId, date);
      if (choice) {
        // Already paid, or on an invoice: that money stays as it is, and nothing more is owed.
        const paid = (
          await db.query(
            `SELECT 1 FROM sales WHERE appointment_id = $1 AND visit_date = $2
             UNION ALL SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE i.state <> 'void' AND l.appointment_id = $1 AND l.visit_date = $2 LIMIT 1`,
            [appointmentId, date],
          )
        ).rowCount;
        const free = paid || (await makeupOf(db, appointmentId))?.paid;
        feeCents = choice === "charge" && !free ? await visitPrice(db, m.businessId, v.row) : 0;
        const r = await markMissed({ db, crypto, stripe }, { businessId: m.businessId, userId: m.userId, row: v.row, day: date, today: t, feeCents, charge: choice === "charge" });
        feeCents = Math.max(0, feeCents - r.kept);
        depositRefundFailed = r.refunded === null;
      }
      await db.query(
        `INSERT INTO lesson_visits (business_id, client_id, appointment_id, visit_date, attendance, missed_choice, marked_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (appointment_id, visit_date) DO UPDATE SET attendance = EXCLUDED.attendance, missed_choice = EXCLUDED.missed_choice, marked_by = EXCLUDED.marked_by, made_up_on = NULL, made_up_appointment_id = NULL`,
        [m.businessId, v.row.client_id, appointmentId, date, b.attendance, choice, m.userId],
      );
    }
    await audit(req, m, "lesson.attendance", v.row.client_id, { appointmentId, date, attendance: b.attendance, choice, feeCents });
    return { feeCents, depositRefundFailed, lesson: await answer(m, appointmentId, date) };
  });

  /** What was covered, what to practice, and the teacher's private note. */
  app.put<P>("/api/businesses/:id/lessons/note", async (req) => {
    const b = z.object({ covered: text, practice: text, privateNote: text, share: z.boolean() }).parse(req.body);
    const { m, appointmentId, date, v } = await change(req, "notes:write");
    if (!v.notes) throw new HttpError(403, "forbidden", "Lesson notes are written by the student's own teachers.");
    await started(m.businessId, date, "A lesson note is written");
    const note: LessonNote = { covered: b.covered, practice: b.practice, privateNote: b.privateNote };
    const empty = lessonNoteEmpty(note);
    await db.query(
      `INSERT INTO lesson_visits (business_id, client_id, appointment_id, visit_date, content_enc, shared, author_user_id, note_updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now())
       ON CONFLICT (appointment_id, visit_date) DO UPDATE SET content_enc = EXCLUDED.content_enc, shared = EXCLUDED.shared, author_user_id = EXCLUDED.author_user_id, note_updated_at = now()`,
      [m.businessId, v.row.client_id, appointmentId, date, empty ? null : crypto.encrypt(JSON.stringify(note)), !empty && b.share, m.userId],
    );
    await audit(req, m, "lesson.note_save", v.row.client_id, { appointmentId, date, shared: !empty && b.share });
    return answer(m, appointmentId, date);
  });

  /** This visit is the make-up for their oldest missed lesson, or isn't after all. */
  app.post<P>("/api/businesses/:id/lessons/makeup", async (req) => {
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    const { m, appointmentId, date, v } = await change(req, "schedule:write");
    if (v.row.recurrence) throw new HttpError(400, "invalid_input", "A make-up lesson is a single visit. Book it on its own, not as part of a repeating lesson.");
    const have = await makeupOf(db, appointmentId);
    if (on && !have) {
      const owed = (await makeupsOwed(db, v.row.client_id)).find((o) => o.date <= date);
      if (!owed) throw new HttpError(409, "none_owed", "No make-up lesson is owed.");
      await db.query("UPDATE lesson_visits SET made_up_on = $2, made_up_appointment_id = $3 WHERE id = $1", [owed.id, date, appointmentId]);
    } else if (!on) await db.query("UPDATE lesson_visits SET made_up_on = NULL, made_up_appointment_id = NULL WHERE made_up_appointment_id = $1", [appointmentId]);
    await audit(req, m, "lesson.makeup", v.row.client_id, { appointmentId, date, on });
    return answer(m, appointmentId, date);
  });

  /** A make-up lesson given without a visit on the schedule: marked done by hand, or owed again. */
  app.post<{ Params: { id: string; lessonId: string } }>("/api/businesses/:id/lessons/:lessonId/made-up", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const { madeUp } = z.object({ madeUp: z.boolean() }).parse(req.body);
    const id = z.uuid().safeParse(req.params.lessonId);
    const l = id.success ? (await db.query<{ client_id: string }>("SELECT client_id FROM lesson_visits WHERE id = $1 AND business_id = $2 AND missed_choice = 'makeup'", [id.data, m.businessId])).rows[0] : undefined;
    if (!l) throw new HttpError(404, "not_found");
    if (!(await teaches(m, l.client_id))) await requireClient(db, m, l.client_id);
    await db.query("UPDATE lesson_visits SET made_up_on = $2, made_up_appointment_id = NULL WHERE id = $1", [id.data, madeUp ? await today(m.businessId) : null]);
    await audit(req, m, "lesson.makeup", l.client_id, { lessonId: id.data!, on: madeUp });
    return { makeupsOwed: await makeupsOwed(db, l.client_id) };
  });

  // ---- The client portal ---------------------------------------------------------------
  /** For the parent (or an adult student): attendance, what was covered and what to practice. Never the private note. */
  app.get<{ Params: { slug: string } }>("/api/portal/:slug/lessons", async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    if (!(await lessonsOn(db, b.id))) return { people: [] };
    const people = [];
    for (const c of s.clients) {
      const lessons = (await lessonsOf(db, c.id, 20)).filter((l) => l.attendance || l.shared);
      if (!lessons.length) continue;
      await recordAudit(db, { action: "portal.lessons_view", outcome: "success", businessId: b.id, resourceType: "client", resourceId: c.id, ip: req.ip });
      people.push({
        id: c.id, name: c.name, makeupsOwed: (await makeupsOwed(db, c.id)).length,
        lessons: lessons.map((l) => {
          const n = l.shared ? noteOf(crypto, l) : null;
          return { id: l.id, date: l.visit_date, teacher: dec(l.teacher_enc).split(" ")[0] ?? "", attendance: l.attendance, missedChoice: l.missed_choice, madeUp: l.made_up, covered: n?.covered ?? "", practice: n?.practice ?? "" };
        }),
      });
    }
    return { people };
  });
}
