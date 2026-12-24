import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can, fromDay, occurrenceDays, toDay, utcToZoned } from "@sas/core";
import { recordAudit } from "./audit.js";
import { HttpError, requireMembership } from "./auth.js";
import { fullSql } from "./client-access.js";
import { isBeautySql } from "./beauty.js";
import { isLessonSql } from "./lessons.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mayOccurOnOrAfter } from "./appointment-range.js";
import { toSchedule, type AppointmentRow } from "./routes/scheduling.js";

/**
 * SOAP notes on a phone (owner, 2026-12-20). "Notes to finish": a provider's own visits of the last two weeks
 * (started already) with no note or an unsigned one; a "Write note" button for each, a card on the home screen,
 * and the Notes to finish page (no email: owner, 2026-12-21: "Just have a reminder in the app"). Quick phrases: each provider's own sentences, encrypted.
 */

type Q = Pick<Db, "query">;

/** How far back a visit still counts as a note to finish. */
export const NOTES_DAYS_BACK = 14;
const MAX_PHRASES = 50;

export interface NoteToFinish {
  appointmentId: string;
  date: string;
  startMinute: number;
  clientId: string;
  clientNameEnc: string;
  serviceName: string | null;
  noteId: string | null;
  /** Personal training: the trainer's visit form instead of a SOAP note (owner, 2026-12-23). */
  training: boolean;
  /** A lesson without its attendance marked (owner, 2026-12-24). */
  lesson: boolean;
}

/** Whether this person writes SOAP notes here: a health business, or they've written one before; and SOAP notes are on (More, Modules). */
async function writesNotes(db: Q, businessId: string, userId: string): Promise<boolean> {
  const r = await db.query(
    "SELECT 1 FROM businesses b WHERE b.id = $1 AND NOT 'soap' = ANY(b.menu_off) AND (b.hipaa OR EXISTS (SELECT 1 FROM soap_notes n WHERE n.business_id = b.id AND n.author_user_id = $2))",
    [businessId, userId],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The person's own visits that need a note, oldest first. */
export async function notesToFinish(db: Q, businessId: string, userId: string, nowMs = Date.now()): Promise<NoteToFinish[]> {
  const soap = await writesNotes(db, businessId, userId);
  const b = (await db.query<{ timezone: string; due_from: string }>("SELECT timezone, notes_due_from::text AS due_from FROM businesses WHERE id = $1", [businessId])).rows[0]!;
  const now = utcToZoned(nowMs, b.timezone);
  const todayN = toDay(now.date);
  // Two weeks back, but never before the business's start date for notes (owner, 2026-12-21: "Start is as of January first").
  const fromN = Math.max(todayN - NOTES_DAYS_BACK, toDay(b.due_from));
  if (fromN > todayN) return [];
  const from = fromDay(fromN);
  const rows = (
    await db.query<AppointmentRow & { client_name_enc: string; service_name: string | null; training: boolean; lesson: boolean; beauty: boolean }>(
      `SELECT a.id, a.staff_user_id, a.client_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates,
              c.name_enc AS client_name_enc, s.name AS service_name, COALESCE(s.training, false) AS training, ${isLessonSql("s")} AS lesson, ${isBeautySql("s")} AS beauty
         FROM appointments a JOIN clients c ON c.id = a.client_id LEFT JOIN services s ON s.id = a.service_id
        WHERE a.business_id = $1 AND a.staff_user_id = $2 AND a.cancelled_at IS NULL AND c.archived_at IS NULL
          AND ($5 OR s.training OR s.lesson) AND a.start_date <= $3 AND ${mayOccurOnOrAfter("a", 4)} AND ${fullSql("c", 2)}`,
      [businessId, userId, now.date, from, soap],
    )
  ).rows;
  const doneIn = async (table: "soap_notes" | "training_visits", locked: "signed_at" | "finished_at") => new Map(
    (
      await db.query<{ appointment_id: string; visit_date: string; id: string; locked: boolean }>(
        `SELECT appointment_id, visit_date, id, ${locked} IS NOT NULL AS locked FROM ${table} WHERE business_id = $1 AND appointment_id IS NOT NULL AND visit_date BETWEEN $2 AND $3`,
        [businessId, from, now.date],
      )
    ).rows.map((r) => [`${r.appointment_id}:${r.visit_date}`, r]),
  );
  const [notes, forms] = await Promise.all([doneIn("soap_notes", "signed_at"), doneIn("training_visits", "finished_at")]);
  const marked = new Set(
    (await db.query<{ appointment_id: string; visit_date: string }>("SELECT appointment_id, visit_date FROM lesson_visits WHERE business_id = $1 AND attendance IS NOT NULL AND visit_date BETWEEN $2 AND $3", [businessId, from, now.date])).rows.map((r) => `${r.appointment_id}:${r.visit_date}`),
  );
  const noShows = new Set(
    (
      await db.query<{ appointment_id: string; visit_date: string }>(
        "SELECT appointment_id, visit_date FROM visit_outcomes WHERE business_id = $1 AND kind = 'no_show' AND visit_date BETWEEN $2 AND $3",
        [businessId, from, now.date],
      )
    ).rows.map((r) => `${r.appointment_id}:${r.visit_date}`),
  );
  const out: NoteToFinish[] = [];
  for (const r of rows) {
    for (const d of occurrenceDays(toSchedule(r), fromN, todayN + 1)) {
      const date = fromDay(d);
      // Today's visits count once they've started.
      if (d === todayN && r.start_minute > now.minute) continue;
      const key = `${r.id}:${date}`;
      if (noShows.has(key)) continue;
      if (r.lesson) {
        if (!marked.has(key)) out.push({ appointmentId: r.id, date, startMinute: r.start_minute, clientId: r.client_id, clientNameEnc: r.client_name_enc, serviceName: r.service_name, noteId: null, training: false, lesson: true });
        continue;
      }
      // A SOAP note already started for a training visit (before the form existed) still counts as its note.
      const form = forms.get(key);
      const note = form ?? notes.get(key);
      const training = form !== undefined || (r.training && !note);
      if (note?.locked || (!training && (!soap || r.beauty) && !note)) continue; // lashes, brows and waxing need no SOAP note
      out.push({ appointmentId: r.id, date, startMinute: r.start_minute, clientId: r.client_id, clientNameEnc: r.client_name_enc, serviceName: r.service_name, noteId: note?.id ?? null, training, lesson: false });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
}

const phrasesSchema = z.object({ phrases: z.array(z.string().trim().min(1).max(300)).max(MAX_PHRASES, `At most ${MAX_PHRASES} phrases.`) });

export async function registerNotesToFinish(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function writer(req: Parameters<typeof requireMembership>[1], businessId: string) {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!can(m.role, "notes:write")) throw new HttpError(403, "forbidden");
    return m;
  }

  /** The person's own notes to finish (client names shown, so it's in the audit log with the count). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/notes/to-finish", async (req) => {
    const m = await writer(req, req.params.id);
    const list = await notesToFinish(db, m.businessId, m.userId);
    if (list.length) await recordAudit(db, { action: "note.to_finish_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: list.length } });
    return {
      visits: list.map((v) => ({ appointmentId: v.appointmentId, date: v.date, startMinute: v.startMinute, clientId: v.clientId, clientName: crypto.decrypt(v.clientNameEnc), serviceName: v.serviceName, noteId: v.noteId, training: v.training, lesson: v.lesson })),
    };
  });

  /** The day notes start counting (owner or admin): visits before it never show as a note to finish. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/notes/start-date", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    return { date: (await db.query<{ d: string }>("SELECT notes_due_from::text AS d FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.d };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/notes/start-date", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { date } = z.object({ date: z.iso.date("Choose a date.").refine((d) => d >= "2000-01-01" && d <= "2100-01-01", "Choose a date.") }).parse(req.body);
    await db.query("UPDATE businesses SET notes_due_from = $2 WHERE id = $1", [m.businessId, date]);
    await recordAudit(db, { action: "business.notes_start_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { date } });
    return { date };
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/notes/phrases", async (req) => {
    const m = await writer(req, req.params.id);
    const row = (await db.query<{ phrases_enc: string }>("SELECT phrases_enc FROM note_phrases WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId])).rows[0];
    const phrases = row ? (JSON.parse(crypto.decrypt(row.phrases_enc)) as string[]) : [];
    if (phrases.length) await recordAudit(db, { action: "note.phrases_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { phrases };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/notes/phrases", async (req) => {
    const m = await writer(req, req.params.id);
    const { phrases } = phrasesSchema.parse(req.body);
    const unique = [...new Set(phrases)];
    await db.query(
      `INSERT INTO note_phrases (business_id, user_id, phrases_enc) VALUES ($1,$2,$3)
       ON CONFLICT (business_id, user_id) DO UPDATE SET phrases_enc = EXCLUDED.phrases_enc, updated_at = now()`,
      [m.businessId, m.userId, crypto.encrypt(JSON.stringify(unique))],
    );
    await recordAudit(db, { action: "note.phrases_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: unique.length } });
    return { phrases: unique };
  });
}
