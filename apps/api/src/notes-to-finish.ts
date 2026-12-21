import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can, fromDay, occurrenceDays, toDay, utcToZoned } from "@sas/core";
import { recordAudit } from "./audit.js";
import { HttpError, requireMembership } from "./auth.js";
import { fullSql } from "./client-access.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";
import { mayOccurOnOrAfter } from "./appointment-range.js";
import { toSchedule, type AppointmentRow } from "./routes/scheduling.js";

/**
 * SOAP notes on a phone (owner, 2026-12-20). "Notes to finish": a provider's own visits of the last two weeks
 * (started already) with no note or an unsigned one; a "Write note" button for each, a card on the home screen,
 * and an evening email with the count only. Quick phrases: each provider's own sentences, encrypted.
 */

type Q = Pick<Db, "query">;

/** How far back a visit still counts as a note to finish. */
export const NOTES_DAYS_BACK = 14;
/** The evening email goes at or after this hour, business time. */
export const NOTES_EVENING_HOUR = 18;
const MAX_PHRASES = 50;

export interface NoteToFinish {
  appointmentId: string;
  date: string;
  startMinute: number;
  clientId: string;
  clientNameEnc: string;
  serviceName: string | null;
  noteId: string | null;
}

/** Whether this person writes SOAP notes here: a health business, or they've written one before. */
async function writesNotes(db: Q, businessId: string, userId: string): Promise<boolean> {
  const r = await db.query(
    "SELECT 1 FROM businesses b WHERE b.id = $1 AND (b.hipaa OR EXISTS (SELECT 1 FROM soap_notes n WHERE n.business_id = b.id AND n.author_user_id = $2))",
    [businessId, userId],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The person's own visits that need a note, oldest first. */
export async function notesToFinish(db: Q, businessId: string, userId: string, nowMs = Date.now()): Promise<NoteToFinish[]> {
  if (!(await writesNotes(db, businessId, userId))) return [];
  const b = (await db.query<{ timezone: string; due_from: string }>("SELECT timezone, notes_due_from::text AS due_from FROM businesses WHERE id = $1", [businessId])).rows[0]!;
  const now = utcToZoned(nowMs, b.timezone);
  const todayN = toDay(now.date);
  // Two weeks back, but never before the business's start date for notes (owner, 2026-12-21: "Start is as of January first").
  const fromN = Math.max(todayN - NOTES_DAYS_BACK, toDay(b.due_from));
  if (fromN > todayN) return [];
  const from = fromDay(fromN);
  const rows = (
    await db.query<AppointmentRow & { client_name_enc: string; service_name: string | null }>(
      `SELECT a.id, a.staff_user_id, a.client_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates,
              c.name_enc AS client_name_enc, s.name AS service_name
         FROM appointments a JOIN clients c ON c.id = a.client_id LEFT JOIN services s ON s.id = a.service_id
        WHERE a.business_id = $1 AND a.staff_user_id = $2 AND a.cancelled_at IS NULL AND c.archived_at IS NULL
          AND a.start_date <= $3 AND ${mayOccurOnOrAfter("a", 4)} AND ${fullSql("c", 2)}`,
      [businessId, userId, now.date, from],
    )
  ).rows;
  const done = new Map(
    (
      await db.query<{ appointment_id: string; visit_date: string; id: string; signed_at: string | null }>(
        "SELECT appointment_id, visit_date, id, signed_at FROM soap_notes WHERE business_id = $1 AND appointment_id IS NOT NULL AND visit_date BETWEEN $2 AND $3",
        [businessId, from, now.date],
      )
    ).rows.map((r) => [`${r.appointment_id}:${r.visit_date}`, r]),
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
      const note = done.get(key);
      if (note?.signed_at) continue;
      out.push({ appointmentId: r.id, date, startMinute: r.start_minute, clientId: r.client_id, clientNameEnc: r.client_name_enc, serviceName: r.service_name, noteId: note?.id ?? null });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
}

export function notesReminderEmail(v: { business: string; count: number; link: string }) {
  const what = `You have ${v.count} SOAP ${v.count === 1 ? "note" : "notes"} to finish`;
  const subject = `${v.business}: ${v.count} ${v.count === 1 ? "note" : "notes"} to finish`;
  const text = `${what}. Open them here: ${v.link}\n\nSAS Business`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `<p>${esc(what)}.</p><p><a href="${esc(v.link)}">See notes to finish</a></p><p>SAS Business</p>`;
  return { subject, text, html };
}

/**
 * Background: each evening (from 6 pm business time), emails each provider with notes to finish, once a day.
 * The count only: no client names, dates or services (no health details in emails).
 */
export async function remindNotesToFinish(db: Db, crypto: FieldCrypto, publicUrl: string, nowMs = Date.now()): Promise<{ sent: number }> {
  const people = (
    await db.query<{ business_id: string; user_id: string; role: string; timezone: string; email_enc: string; name: string; display_name: string | null }>(
      `SELECT m.business_id, m.user_id, m.role, b.timezone, u.email_enc, b.name, b.display_name
         FROM memberships m JOIN businesses b ON b.id = m.business_id JOIN users u ON u.id = m.user_id
        WHERE b.closed_at IS NULL
          AND (m.notes_reminded_on IS NULL OR m.notes_reminded_on < to_char((to_timestamp($1 / 1000.0) AT TIME ZONE b.timezone)::date, 'YYYY-MM-DD'))
          AND EXTRACT(HOUR FROM (to_timestamp($1 / 1000.0) AT TIME ZONE b.timezone)) >= $2
          AND EXISTS (SELECT 1 FROM appointments a WHERE a.business_id = m.business_id AND a.staff_user_id = m.user_id)
        LIMIT 200`,
      [nowMs, NOTES_EVENING_HOUR],
    )
  ).rows;
  let sent = 0;
  for (const p of people) {
    if (!can(p.role as never, "notes:write") || !can(p.role as never, "phi:read")) continue;
    const today = utcToZoned(nowMs, p.timezone).date;
    const list = await notesToFinish(db, p.business_id, p.user_id, nowMs);
    if (list.length) {
      const mail = await mailSettings(db, crypto, p.business_id);
      if (!mail) continue;
      const msg = notesReminderEmail({ business: p.display_name || p.name, count: list.length, link: `${publicUrl.replace(/\/$/, "")}/notes/to-finish` });
      try {
        await sendMail(mail, crypto.decrypt(p.email_enc), msg.subject, msg.text, msg.html);
      } catch {
        continue; // Tried again on the next run.
      }
      sent++;
      await recordAudit(db, { action: "note.reminder_sent", outcome: "success", actorUserId: null, businessId: p.business_id, resourceType: "user", resourceId: p.user_id, metadata: { count: list.length } });
    }
    // Checked for today either way (nothing to finish, or emailed).
    await db.query("UPDATE memberships SET notes_reminded_on = $3 WHERE business_id = $1 AND user_id = $2", [p.business_id, p.user_id, today]);
  }
  return { sent };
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
      visits: list.map((v) => ({ appointmentId: v.appointmentId, date: v.date, startMinute: v.startMinute, clientId: v.clientId, clientName: crypto.decrypt(v.clientNameEnc), serviceName: v.serviceName, noteId: v.noteId })),
    };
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
