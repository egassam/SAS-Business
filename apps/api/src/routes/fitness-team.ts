import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { CHECKIN_QUESTIONS, NON_PROVIDER_ROLES, SLIP_WINDOW_DAYS, addDays, slipMessage, slipReasons, type Checkin } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership, type MembershipContext } from "../auth.js";
import { campaignEmail, unsubscribeHeaders } from "../campaigns.js";
import { seesFullClient, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailErrorText, mailSettings, sendClientMail } from "../email.js";
import { seesWorkoutsSql } from "../fitness.js";
import { requireWorkouts } from "./fitness.js";
import { membersAway } from "./member-reports.js";
import { businessToday, catchUp } from "./memberships.js";
import { inTransaction } from "./scheduling.js";

/**
 * The people side of workouts (owner, 2026-12-22):
 * - weekly check-ins, read by the person's trainer and the owner;
 * - short notes between a client's trainers and the providers who see their whole record (a massage therapist, say),
 *   only while the client's OK stands;
 * - who's slipping away, with a message ready to send. Reasons are counts and days only.
 */
const uuid = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

export const checkinBody = z.object({
  ...(Object.fromEntries(CHECKIN_QUESTIONS.map((q) => [q, z.number("Answer all three questions.").int().min(1).max(5)])) as Record<(typeof CHECKIN_QUESTIONS)[number], z.ZodNumber>),
  note: z.string().trim().max(1000).default(""),
});

/** The client's OK for trainers and providers to share notes: given, or taken back. */
export async function setNotesOk(db: Db, businessId: string, clientId: string, ok: boolean, recordedBy: string | null): Promise<void> {
  if (ok) await db.query("INSERT INTO fitness_notes_ok (client_id, business_id, recorded_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [clientId, businessId, recordedBy]);
  else await db.query("DELETE FROM fitness_notes_ok WHERE client_id = $1", [clientId]);
}

export async function checkinsOf(db: Pick<Db, "query">, crypto: FieldCrypto, clientId: string, limit = 12) {
  return (await db.query("SELECT id, week::text AS week, answers_enc, seen_at IS NOT NULL AS seen FROM fitness_checkins WHERE client_id = $1 ORDER BY week DESC LIMIT $2", [clientId, limit])).rows.map((r) => ({
    id: r.id as string, week: r.week as string, answers: JSON.parse(crypto.decrypt(r.answers_enc)) as Checkin, seen: r.seen as boolean,
  }));
}

export function registerFitnessTeam(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  type P = { Params: { id: string } };
  type PC = { Params: { id: string; clientId: string } };
  const provider = (req: FastifyRequest, id: string) => requireMembership(db, req, id, "notes:write");
  const audit = (req: FastifyRequest, m: MembershipContext, action: string, resourceId?: string, metadata: Record<string, string | number | boolean> = {}) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ...(resourceId ? { resourceId } : {}), ip: req.ip, metadata });

  // ---- Weekly check-ins ------------------------------------------------------------------
  app.get<P>("/api/businesses/:id/fitness/checkins", async (req) => {
    const m = await provider(req, req.params.id);
    const rows = (
      await db.query(
        `SELECT k.id, k.client_id, c.name_enc, k.week::text AS week, k.answers_enc FROM fitness_checkins k JOIN clients c ON c.id = k.client_id
          WHERE k.business_id = $1 AND $2::uuid IS NOT NULL AND k.seen_at IS NULL AND c.archived_at IS NULL AND ${seesWorkoutsSql("k.client_id", 2, m.role)} ORDER BY k.created_at`,
        [m.businessId, m.userId],
      )
    ).rows;
    if (rows.length) await audit(req, m, "fitness.checkins_view", undefined, { count: rows.length });
    return { checkins: rows.map((r) => ({ id: r.id, clientId: r.client_id, name: crypto.decrypt(r.name_enc), week: r.week, answers: JSON.parse(crypto.decrypt(r.answers_enc)) as Checkin })) };
  });
  app.post<{ Params: { id: string; checkinId: string } }>("/api/businesses/:id/fitness/checkins/:checkinId/seen", async (req) => {
    const m = await provider(req, req.params.id);
    const r = await db.query<{ client_id: string }>(
      `UPDATE fitness_checkins k SET seen_at = now(), seen_by = $3 WHERE k.id = $1 AND k.business_id = $2 AND k.seen_at IS NULL AND ${seesWorkoutsSql("k.client_id", 3, m.role)} RETURNING client_id`,
      [uuid(req.params.checkinId), m.businessId, m.userId],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "fitness.checkin_seen", r.rows[0]!.client_id, { checkin: req.params.checkinId });
    return { ok: true };
  });
  app.get<PC>("/api/businesses/:id/fitness/people/:clientId/checkins", async (req) => {
    const m = await provider(req, req.params.id);
    const clientId = await requireWorkouts(db, m, req.params.clientId);
    const checkins = await checkinsOf(db, crypto, clientId);
    await audit(req, m, "fitness.checkins_view", clientId, { count: checkins.length });
    return { checkins };
  });

  // ---- Notes between trainers and providers ------------------------------------------------
  /** The client's trainers, and providers who already see the client's whole record. Not the owner just for being the owner. */
  async function noteTeam(req: FastifyRequest, id: string, raw: string): Promise<{ m: MembershipContext; clientId: string }> {
    const m = await provider(req, id);
    const clientId = uuid(raw);
    if (NON_PROVIDER_ROLES.includes(m.role)) throw new HttpError(403, "forbidden");
    const trainer = (await db.query("SELECT 1 FROM fitness_trainers WHERE business_id = $1 AND client_id = $2 AND user_id = $3", [m.businessId, clientId, m.userId])).rowCount;
    if (!trainer && !(await seesFullClient(db, m.businessId, m.userId, clientId))) throw new HttpError(404, "not_found");
    return { m, clientId };
  }
  const okOf = async (clientId: string) => (await db.query<{ recorded_by: string | null }>("SELECT recorded_by FROM fitness_notes_ok WHERE client_id = $1", [clientId])).rows[0] ?? null;

  app.get<PC>("/api/businesses/:id/fitness/clients/:clientId/notes", async (req) => {
    const { m, clientId } = await noteTeam(req, req.params.id, req.params.clientId);
    const ok = await okOf(clientId);
    const hasTrainer = !!(await db.query("SELECT 1 FROM fitness_trainers WHERE client_id = $1", [clientId])).rowCount;
    const rows = ok ? (await db.query("SELECT n.id, n.note_enc, n.created_at, n.created_by, u.name_enc FROM fitness_notes n LEFT JOIN users u ON u.id = n.created_by WHERE n.client_id = $1 ORDER BY n.created_at DESC LIMIT 200", [clientId])).rows : [];
    await audit(req, m, "fitness.notes_view", clientId, { count: rows.length });
    return {
      ok: !!ok, byClient: !!ok && !ok.recorded_by, hasTrainer,
      notes: rows.map((n) => ({ id: n.id, text: crypto.decrypt(n.note_enc), at: n.created_at, by: n.name_enc ? crypto.decrypt(n.name_enc) : "Former team member", mine: n.created_by === m.userId })),
    };
  });
  app.put<PC>("/api/businesses/:id/fitness/clients/:clientId/notes-ok", async (req) => {
    const { m, clientId } = await noteTeam(req, req.params.id, req.params.clientId);
    const b = z.object({ ok: z.boolean(), clientAgreed: z.boolean().default(false) }).parse(req.body);
    if (b.ok && !b.clientAgreed) throw new HttpError(400, "consent_needed", "Confirm the client agreed before sharing notes.");
    await setNotesOk(db, m.businessId, clientId, b.ok, m.userId);
    await audit(req, m, "fitness.notes_ok", clientId, { ok: b.ok });
    return { ok: true };
  });
  app.post<PC>("/api/businesses/:id/fitness/clients/:clientId/notes", async (req, reply) => {
    const { m, clientId } = await noteTeam(req, req.params.id, req.params.clientId);
    const { text } = z.object({ text: z.string().trim().min(1, "Write a note first.").max(1000) }).parse(req.body);
    if (!(await okOf(clientId))) throw new HttpError(409, "consent_needed", "The client hasn't agreed to sharing notes, or took it back.");
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_notes (business_id, client_id, note_enc, created_by) VALUES ($1,$2,$3,$4) RETURNING id", [m.businessId, clientId, crypto.encrypt(text), m.userId])).rows[0]!.id;
    await audit(req, m, "fitness.note_add", clientId, { note: id });
    return reply.status(201).send({ id });
  });
  app.delete<{ Params: { id: string; clientId: string; noteId: string } }>("/api/businesses/:id/fitness/clients/:clientId/notes/:noteId", async (req) => {
    const { m, clientId } = await noteTeam(req, req.params.id, req.params.clientId);
    if (!(await db.query("DELETE FROM fitness_notes WHERE id = $1 AND client_id = $2 AND created_by = $3", [uuid(req.params.noteId), clientId, m.userId])).rowCount) throw new HttpError(404, "not_found", "Only the person who wrote a note can delete it.");
    await audit(req, m, "fitness.note_delete", clientId, { note: req.params.noteId });
    return { ok: true };
  });

  // ---- Slipping away -----------------------------------------------------------------------------
  /** A trainer's own clients; for the owner, also members whose client record they may see. */
  app.get<P>("/api/businesses/:id/fitness/slipping", async (req) => {
    const m = await provider(req, req.params.id);
    const b = (await db.query("SELECT name, display_name, hipaa, timezone, at_risk_days, member_grace_days FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const today = await businessToday(db, m.businessId);
    await catchUp(db, m.businessId, today);
    const away = new Map((await membersAway(db, m.businessId, today, b.member_grace_days)).map((x) => [x.clientId, x.daysAway]));
    const from = addDays(today, -SLIP_WINDOW_DAYS);
    const rows = (
      await db.query(
        `SELECT c.id, c.name_enc, c.phone_enc, c.email_enc IS NOT NULL AS has_email, c.marketing_emails, EXISTS (SELECT 1 FROM fitness_trainers t JOIN memberships tm ON tm.business_id = t.business_id AND tm.user_id = t.user_id WHERE t.client_id = c.id) AS has_trainer,
                GREATEST((SELECT max(day) FROM fitness_sets s WHERE s.client_id = c.id), (SELECT max((p.started_at AT TIME ZONE $5)::date) FROM fitness_plans p WHERE p.client_id = c.id AND p.ended_at IS NULL))::text AS last_workout,
                (SELECT max(week)::text FROM fitness_checkins k WHERE k.client_id = c.id) AS last_checkin,
                (SELECT max(sent_at) FROM auto_email_log l WHERE l.client_id = c.id AND l.kind = 'trainer_message' AND l.status = 'sent') AS last_sent,
                ((SELECT count(*) FROM appointments a WHERE a.client_id = c.id AND a.cancelled_at > now() - interval '${SLIP_WINDOW_DAYS} days')
                 -- One date taken out of a repeating visit, unless they came another day that week instead.
                 + (SELECT count(*) FROM appointments a CROSS JOIN unnest(a.skip_dates) d WHERE a.client_id = c.id AND a.cancelled_at IS NULL AND d BETWEEN $3 AND $4
                      AND NOT EXISTS (SELECT 1 FROM visit_outcomes o WHERE o.appointment_id = a.id AND o.visit_date = d)
                      AND NOT EXISTS (SELECT 1 FROM appointments x WHERE x.client_id = c.id AND x.id <> a.id AND x.recurrence IS NULL AND x.cancelled_at IS NULL AND abs(x.start_date::date - d::date) < 7))
                 + (SELECT count(*) FROM visit_outcomes o JOIN appointments a ON a.id = o.appointment_id WHERE o.client_id = c.id AND a.cancelled_at IS NULL AND o.visit_date BETWEEN $3 AND $4)
                 + (SELECT count(*) FROM class_bookings cb JOIN class_sessions cs ON cs.id = cb.session_id WHERE cb.client_id = c.id AND cb.status IN ('cancelled','late_cancel','no_show') AND cs.class_date BETWEEN $3 AND $4))::int AS missed
           FROM clients c
          WHERE c.business_id = $1 AND c.archived_at IS NULL AND NOT c.retention_off AND (c.retention_snooze_until IS NULL OR c.retention_snooze_until <= $4) AND ${seesWorkoutsSql("c.id", 2, m.role)}
            AND (EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = c.id) OR (c.id = ANY($6::uuid[]) AND (NOT $7::boolean OR EXISTS (SELECT 1 FROM fitness_sets s WHERE s.client_id = c.id) OR ${visibleSql("c", 2)})))`,
        [m.businessId, m.userId, from, today, b.timezone, [...away.keys()], b.hipaa],
      )
    ).rows;
    const me = crypto.decrypt((await db.query("SELECT name_enc FROM users WHERE id = $1", [m.userId])).rows[0].name_enc).split(" ")[0]!;
    const out = [];
    for (const r of rows) {
      // Neither a member nor someone's client any more: they've left, not slipping.
      if (!r.has_trainer && !away.has(r.id)) continue;
      const reasons = slipReasons({ today, away: away.get(r.id) ?? null, awayLimit: b.at_risk_days, missed: r.missed, lastWorkout: r.last_workout, lastCheckin: r.last_checkin });
      if (!reasons.length) continue;
      const name = crypto.decrypt(r.name_enc);
      out.push({
        clientId: r.id as string, name, reasons, phone: r.phone_enc ? crypto.decrypt(r.phone_enc) : null, lastSent: r.last_sent as string | null,
        message: slipMessage(name.split(" ")[0]!, me, b.display_name || b.name),
        cantEmail: !r.has_email ? "No email address on file." : !r.marketing_emails ? "They said no to emails like this. Call or text instead." : null,
      });
    }
    out.sort((x, y) => Number(!!x.lastSent) - Number(!!y.lastSent) || y.reasons.length - x.reasons.length || x.name.localeCompare(y.name));
    await audit(req, m, "fitness.slipping_view", undefined, { count: out.length });
    return { people: out };
  });

  /** Sends the message by email, from the business, once a day at most. It says how to unsubscribe, like any email asking someone back. */
  app.post<PC>("/api/businesses/:id/fitness/people/:clientId/message", async (req) => {
    const m = await provider(req, req.params.id);
    const clientId = await requireWorkouts(db, m, req.params.clientId);
    const { text } = z.object({ text: z.string().trim().min(1, "Write a message first.").max(2000) }).parse(req.body);
    const c = (await db.query("SELECT name_enc, email_enc, marketing_emails FROM clients WHERE id = $1 AND archived_at IS NULL", [clientId])).rows[0];
    if (!c?.email_enc || !c.marketing_emails) throw new HttpError(409, "cannot_email", "This person can't be emailed. Call or text instead.");
    const mail = await mailSettings(db, crypto, m.businessId);
    if (!mail) throw new HttpError(409, "email_not_set_up", "Set up email first: More, then Email and reminders.");
    const b = (await db.query("SELECT name, display_name, brand_color, marketing_address_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    if (!b.marketing_address_enc) throw new HttpError(409, "address_needed", "Add your mailing address first, in Marketing. The law (CAN-SPAM) asks for it in emails like this.");
    const claim = await inTransaction(db, async (q) =>
      (
        await q.query<{ id: string }>(
          `INSERT INTO auto_email_log (business_id, client_id, kind, occasion, status) VALUES ($1,$2,'trainer_message',$3,'sending')
           ON CONFLICT (client_id, kind, occasion) DO UPDATE SET status = 'sending', attempts = auto_email_log.attempts + 1 WHERE auto_email_log.status = 'failed' RETURNING id`,
          [m.businessId, clientId, await businessToday(db, m.businessId)],
        )
      ).rows[0],
    );
    if (!claim) throw new HttpError(409, "already_sent", "Someone already emailed them today.");
    const business = b.display_name || b.name;
    try {
      const msg = campaignEmail({ business, brandColor: b.brand_color, subject: `A note from ${business}`, body: text, buttonText: "", buttonUrl: "", address: crypto.decrypt(b.marketing_address_enc), replyTo: mail.fromAddress }, crypto.decrypt(c.name_enc));
      await sendClientMail(mail, crypto.decrypt(c.email_enc), msg.subject, msg.text, msg.html, [], unsubscribeHeaders(mail.fromAddress));
      await db.query("UPDATE auto_email_log SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [claim.id]);
    } catch (err) {
      await db.query("UPDATE auto_email_log SET status = 'failed', error = $2 WHERE id = $1", [claim.id, mailErrorText(err).slice(0, 300)]);
      throw new HttpError(502, "email_failed", `The email did not go out. ${mailErrorText(err)}`);
    }
    await audit(req, m, "fitness.message_sent", clientId);
    return { ok: true };
  });
}
