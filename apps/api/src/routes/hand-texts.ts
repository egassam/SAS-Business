import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { fromDay, handReminderText, occurrenceDays, toDay, usPhoneE164, utcToZoned, type Recurrence } from "@sas/core";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient, visibleClientIds } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

const day = z.iso.date("Choose a day.");
type Member = Awaited<ReturnType<typeof requireMembership>>;

/**
 * Tap-to-send text reminders (owner, 2026-12-24): one day's clients, each with a reminder ready to open in the
 * person's own texting app. The app sends nothing itself. Providers get their own visits; the owner, admins, managers
 * and the front desk everyone's, always only clients they may see (client-access.ts).
 */
export function registerHandTexts(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  async function visitsOn(m: Member, date: string) {
    const b = (
      await db.query<{ name: string; timezone: string; contact_phone: string | null; phone_contact: string; plan_status: string }>(
        "SELECT COALESCE(display_name, name) AS name, timezone, contact_phone, phone_contact, plan_status FROM businesses WHERE id = $1",
        [m.businessId],
      )
    ).rows[0]!;
    const n = toDay(date);
    const rows = (
      await db.query<{ id: string; staff_user_id: string; client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[]; staff_name_enc: string | null; name_enc: string; phone_enc: string | null; text_ok: boolean; stopped: boolean }>(
        `SELECT a.id, a.staff_user_id, a.client_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, u.name_enc AS staff_name_enc, c.name_enc, c.phone_enc, c.text_ok,
                (NOT c.text_ok AND EXISTS (SELECT 1 FROM text_log l WHERE l.client_id = c.id AND l.status = 'opted_out')) AS stopped
           FROM appointments a JOIN clients c ON c.id = a.client_id LEFT JOIN users u ON u.id = a.staff_user_id
          WHERE a.business_id = $1 AND a.cancelled_at IS NULL AND a.start_date <= $2 AND ${mayOccurOnOrAfter("a", 3)}
            AND NOT EXISTS (SELECT 1 FROM visit_outcomes o WHERE o.appointment_id = a.id AND o.visit_date = $2)
          ORDER BY a.start_minute`,
        [m.businessId, date, fromDay(n - 1)],
      )
    ).rows.filter((r) => occurrenceDays({ startDate: r.start_date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, recurrence: r.recurrence, skipDates: r.skip_dates }, n, n + 1).includes(n));
    // Only visits still to come.
    const now = utcToZoned(Date.now(), b.timezone);
    const ahead = rows.filter((r) => date > now.date || (date === now.date && r.start_minute > now.minute));
    const visible = await visibleClientIds(db, m.businessId, m.userId);
    const mine = ahead.filter((r) => visible.has(r.client_id) && (m.role !== "staff" || r.staff_user_id === m.userId));
    return { b, today: now.date, mine, others: m.role === "staff" ? 0 : ahead.length - mine.length };
  }

  app.get<{ Params: { id: string }; Querystring: { date?: string } }>("/api/businesses/:id/hand-texts", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const date = day.parse(req.query.date);
    const { b, mine, others } = await visitsOn(m, date);
    const ids = [...new Set(mine.map((r) => r.client_id))];
    const tapped = new Map(
      (await db.query<{ client_id: string; minutes: number[]; sent_at: Date }>("SELECT DISTINCT ON (client_id) client_id, minutes, sent_at FROM hand_texts WHERE business_id = $1 AND visit_date = $2 AND client_id = ANY($3) ORDER BY client_id, sent_at DESC", [m.businessId, date, ids])).rows.map((r) => [r.client_id, r]),
    );
    const auto = new Set(
      (await db.query<{ client_id: string }>("SELECT client_id FROM text_log WHERE business_id = $1 AND visit_date = $2 AND kind = 'reminder' AND status = 'sent' AND client_id = ANY($3)", [m.businessId, date, ids])).rows.map((r) => r.client_id),
    );
    const clients = ids
      .map((id) => {
        const visits = mine.filter((r) => r.client_id === id);
        const c = visits[0]!;
        const phone = c.phone_enc ? crypto.decrypt(c.phone_enc) : null;
        const minutes = visits.map((v) => v.start_minute);
        const t = tapped.get(id);
        return {
          clientId: id,
          name: crypto.decrypt(c.name_enc),
          minutes,
          staff: [...new Set(visits.flatMap((v) => (v.staff_name_enc ? [crypto.decrypt(v.staff_name_enc)] : [])))],
          phone,
          /** The number to text; null when it's missing or isn't a 10-digit US number. */
          to: usPhoneE164(phone),
          textOk: c.text_ok,
          /** They answered STOP to the business's texts. */
          stopped: c.stopped,
          text: handReminderText({ business: b.name, date, minutes, phone: b.contact_phone, phoneVia: b.phone_contact }),
          sentAt: t ? new Date(t.sent_at).toISOString() : null,
          /** A visit was moved or added after the text. */
          changed: !!t && t.minutes.join() !== minutes.join(),
          /** The app's own automatic text already went out. */
          autoSent: auto.has(id),
        };
      });
    await recordAudit(db, { action: "hand_texts.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { date, count: clients.length } });
    return {
      date,
      clients,
      /** Visits with clients this person can't see: their own provider or the front desk texts them. */
      others,
      practice: b.plan_status === "practice",
    };
  });

  /** They tapped Text (or it wasn't sent after all). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/hand-texts", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const body = z.object({ clientId: z.uuid(), date: day, sent: z.boolean() }).parse(req.body);
    await requireClient(db, m, body.clientId);
    const minutes = (await visitsOn(m, body.date)).mine.filter((r) => r.client_id === body.clientId).map((r) => r.start_minute);
    if (!minutes.length) throw new HttpError(404, "not_found", "That visit isn't on the list any more. Reload the page.");
    await db.query("DELETE FROM hand_texts WHERE business_id = $1 AND client_id = $2 AND visit_date = $3", [m.businessId, body.clientId, body.date]);
    if (body.sent) await db.query("INSERT INTO hand_texts (business_id, client_id, visit_date, minutes, sent_by) VALUES ($1,$2,$3,$4,$5)", [m.businessId, body.clientId, body.date, minutes, m.userId]);
    await recordAudit(db, { action: "hand_texts.mark", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: body.clientId, ip: req.ip, metadata: { date: body.date, sent: body.sent } });
    return { ok: true };
  });
}
