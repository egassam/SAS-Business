import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  EMPTY_TRAINING_VISIT, MEASURES, bodyText, can, cleanSet, finishedVisit, occurrenceDays, regionLabel, toDay, utcToZoned, visitDraftProblem, visitFinishProblem,
  type Recurrence, type TrainingVisit,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireFullClient, seesFullClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { setsOf } from "../fitness.js";
import { exerciseList, lastTimes, lastVisit, loggedOn, measuresFor, startingExercises, trainingGoals } from "../training.js";
import { visitStartsAt } from "../visit-links.js";
import { inTransaction } from "./scheduling.js";

/**
 * The trainer's form after each personal training visit (owner, 2026-12-23: "a different form for the trainer to fill out
 * after each visit. Soap notes didn't work"). Seen by the same people as SOAP notes. Finishing it locks it, puts the
 * exercises in the client's Workouts history and the measurements in their progress, and shows the client the exercises
 * and the plan for next time.
 */
const date = z.iso.date();
const n = z.number().finite();
const text = z.string().max(5000);
const contentSchema = z.object({
  exercises: z
    .array(
      z.object({
        exerciseId: z.uuid().nullable(), name: z.string().trim().min(1, "Give each exercise a name.").max(80), measure: z.enum(MEASURES), plan: z.string().max(300).default(""),
        sets: z.array(z.object({ id: z.uuid(), done: z.boolean(), set: z.object({ weight: n.optional(), reps: n.optional(), seconds: n.optional(), minutes: n.optional(), distance: n.optional() }) })).max(20, "Add up to 20 sets to an exercise."),
      }),
    )
    .max(30, "Add up to 30 exercises."),
  energy: z.number().int().min(1).max(5).nullable(),
  effort: z.number().int().min(1).max(10).nullable(),
  form: z.number().int().min(1).max(3).nullable(),
  pain: z.boolean().nullable(),
  painMarks: z.array(z.object({ region: z.string().max(40), kind: z.literal("pain"), x: n.optional(), y: n.optional() })).max(60),
  painNote: text, next: text, homework: text,
  body: z.object({ weight: n.optional(), chest: n.optional(), waist: n.optional(), hips: n.optional(), arm: n.optional(), thigh: n.optional() }),
  adult: z.boolean().default(false),
  notes: text,
});

export async function registerTraining(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  type P = { Params: { id: string } };
  type PV = { Params: { id: string; visitId: string } };
  interface Row { id: string; business_id: string; client_id: string; appointment_id: string | null; visit_date: string; author_user_id: string; content_enc: string; finished_at: Date | null; finished_by: string | null }

  async function writer(req: FastifyRequest, businessId: string) {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!can(m.role, "notes:write")) throw new HttpError(403, "forbidden");
    return m;
  }
  /** A form whose client the person sees in full (otherwise "not found"); never the front desk. */
  async function load(m: { businessId: string; userId: string }, visitId: string): Promise<Row> {
    const id = z.uuid().safeParse(visitId);
    const v = id.success ? (await db.query<Row>("SELECT * FROM training_visits WHERE id = $1 AND business_id = $2", [id.data, m.businessId])).rows[0] : undefined;
    if (!v) throw new HttpError(404, "not_found");
    await requireFullClient(db, m, v.client_id);
    return v;
  }
  const audit = (req: FastifyRequest, m: { businessId: string; userId: string }, action: string, visitId: string, metadata?: Record<string, string | number | boolean>) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "training_visit", resourceId: visitId, ip: req.ip, ...(metadata ? { metadata } : {}) });
  const open = (v: Row) => JSON.parse(crypto.decrypt(v.content_enc)) as TrainingVisit;
  const locked = () => new HttpError(409, "note_signed", "This form is finished and can't be changed. Add to it instead.");
  const todayAt = async (businessId: string) => {
    const timezone = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return { timezone, today: utcToZoned(Date.now(), timezone).date };
  };

  /** Checks what was sent. Names and kinds of listed exercises come from the business's list, not the page. */
  async function readContent(businessId: string, raw: unknown): Promise<TrainingVisit> {
    const c = contentSchema.parse(raw) as TrainingVisit;
    const ids = [...new Set(c.exercises.flatMap((e) => e.exerciseId ?? []))];
    const list = new Map((ids.length ? (await db.query("SELECT id, name, measure FROM fitness_exercises WHERE business_id = $1 AND id = ANY($2)", [businessId, ids])).rows : []).map((e) => [e.id as string, e]));
    if (list.size !== ids.length) throw new HttpError(400, "invalid_input", "One of the exercises isn't in your list any more.");
    c.exercises = c.exercises.map((e) => (e.exerciseId ? { ...e, name: list.get(e.exerciseId)!.name, measure: list.get(e.exerciseId)!.measure } : e));
    const problem = visitDraftProblem(c);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    return c;
  }

  /** Starts the form for a visit (one per visit), or for a day with no visit booked. */
  app.post<P>("/api/businesses/:id/training-visits", async (req, reply) => {
    const m = await writer(req, req.params.id);
    const b = z.object({ clientId: z.uuid(), appointmentId: z.uuid().nullable().default(null), visitDate: date.optional() }).parse(req.body);
    if (!(await seesFullClient(db, m.businessId, m.userId, b.clientId))) throw new HttpError(400, "invalid_input", "Choose a client from this business.");
    const visitDate = b.visitDate ?? (await todayAt(m.businessId)).today;
    if (b.appointmentId) {
      const a = (
        await db.query<{ client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }>(
          "SELECT client_id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments WHERE id = $1 AND business_id = $2", [b.appointmentId, m.businessId],
        )
      ).rows[0];
      const d = toDay(visitDate);
      if (!b.visitDate || !a || a.client_id !== b.clientId || !occurrenceDays({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, d, d + 1).length)
        throw new HttpError(400, "invalid_input", "There is no such visit for this client.");
    }
    const content: TrainingVisit = { ...EMPTY_TRAINING_VISIT, exercises: await startingExercises(db, crypto, m.businessId, b.clientId, visitDate) };
    const r = await db.query<{ id: string }>(
      "INSERT INTO training_visits (business_id, client_id, appointment_id, visit_date, author_user_id, content_enc) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (appointment_id, visit_date) WHERE appointment_id IS NOT NULL DO NOTHING RETURNING id",
      [m.businessId, b.clientId, b.appointmentId, visitDate, m.userId, crypto.encrypt(JSON.stringify(content))],
    );
    if (!r.rowCount) {
      const have = (await db.query<{ id: string }>("SELECT id FROM training_visits WHERE appointment_id = $1 AND visit_date = $2", [b.appointmentId, visitDate])).rows[0]!;
      throw Object.assign(new HttpError(409, "note_exists", "This visit already has a form."), { noteId: have.id });
    }
    await audit(req, m, "training_visit.create", r.rows[0]!.id);
    return reply.status(201).send({ id: r.rows[0]!.id });
  });

  app.get<PV>("/api/businesses/:id/training-visits/:visitId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const v = await load(m, req.params.visitId);
    const content = open(v);
    const added = (await db.query("SELECT author_user_id, text_enc, created_at FROM training_visit_additions WHERE visit_id = $1 ORDER BY created_at", [v.id])).rows;
    const who = new Map((await db.query("SELECT id, name_enc FROM users WHERE id = ANY($1)", [[v.author_user_id, v.finished_by, ...added.map((a) => a.author_user_id)].filter(Boolean)])).rows.map((u) => [u.id as string, crypto.decrypt(u.name_enc)]));
    const client = (await db.query("SELECT name_enc FROM clients WHERE id = $1", [v.client_id])).rows[0];
    const canWrite = can(m.role, "notes:write");
    await audit(req, m, "training_visit.view", v.id);

    // The last visit's plan goes at the top (owner, 2026-12-23), for a finished form too.
    const last = await lastVisit(db, crypto, v.client_id, { date: v.visit_date, id: v.id });
    if (last) await audit(req, m, "training_visit.view", last.id, { for: "last_visit" });
    // Under 18: no measurements anywhere, also not ones written before the team marked them (as in their progress).
    const measures = await measuresFor(db, crypto, v.client_id, (await todayAt(m.businessId)).today);
    if (measures === "minor") {
      content.body = {};
      if (last) last.content.body = {};
    }
    let draft = null;
    if (!v.finished_at && canWrite) {
      const sets = await setsOf(db, crypto, v.client_id);
      const inForm = new Set(content.exercises.flatMap((e) => e.sets.map((s) => s.id)));
      const goals = await trainingGoals(db, crypto, v.client_id);
      if (goals) await recordAudit(db, { action: "intake.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: goals.formId, ip: req.ip, metadata: { for: "training_visit" } });
      draft = {
        goals, exercises: await exerciseList(db, m.businessId), lastTimes: lastTimes(sets, v.visit_date),
        /** Logged in Workouts since the form was started, on the client's phone or by the team. */
        logged: loggedOn(sets, v.visit_date).map((e) => ({ ...e, sets: e.sets.filter((s) => !inForm.has(s.id)) })).filter((e) => e.sets.length),
        measures,
      };
    }
    return {
      id: v.id, clientId: v.client_id, clientName: crypto.decrypt(client.name_enc), appointmentId: v.appointment_id, visitDate: v.visit_date, author: who.get(v.author_user_id) ?? "",
      finishedAt: v.finished_at, finishedBy: v.finished_by ? (who.get(v.finished_by) ?? "") : null, content, canWrite,
      additions: added.map((a) => ({ author: who.get(a.author_user_id) ?? "", text: crypto.decrypt(a.text_enc), createdAt: a.created_at })),
      last: last && {
        id: last.id, date: last.date, next: last.content.next, homework: last.content.homework,
        pain: last.content.pain ? [[...new Set(last.content.painMarks.map((x) => regionLabel(x.region)))].join(", "), last.content.painNote].filter(Boolean).join(". ") : "",
        body: bodyText(last.content.body),
      },
      draft,
    };
  });

  /** Saves a draft as it's typed. */
  app.put<PV>("/api/businesses/:id/training-visits/:visitId", async (req) => {
    const m = await writer(req, req.params.id);
    const v = await load(m, req.params.visitId);
    if (v.finished_at) throw locked();
    const b = z.object({ content: z.unknown(), auto: z.boolean().optional() }).parse(req.body);
    const content = await readContent(m.businessId, b.content);
    const r = await db.query("UPDATE training_visits SET content_enc = $2, updated_at = now() WHERE id = $1 AND finished_at IS NULL", [v.id, crypto.encrypt(JSON.stringify(content))]);
    if (!r.rowCount) throw locked();
    await audit(req, m, "training_visit.update", v.id, b.auto ? { auto: true } : undefined);
    return { ok: true };
  });

  app.post<PV>("/api/businesses/:id/training-visits/:visitId/finish", async (req) => {
    const m = await writer(req, req.params.id);
    const seen = await load(m, req.params.visitId);
    const { timezone, today } = await todayAt(m.businessId);
    const done = await inTransaction(db, async (c) => {
      const v = (await c.query<Row>("SELECT * FROM training_visits WHERE id = $1 FOR UPDATE", [seen.id])).rows[0];
      if (!v) throw new HttpError(404, "not_found");
      if (v.finished_at) throw locked();
      if (v.visit_date > today) throw new HttpError(400, "invalid_input", "This visit hasn't happened yet. Finish the form on the day of the visit or later.");
      const draft = open(v);
      const problem = visitFinishProblem(draft);
      if (problem) throw new HttpError(400, "invalid_input", problem);
      const content = finishedVisit(draft);
      const measured = Object.values(content.body).some((x) => x !== undefined);
      if (measured) {
        const age = await measuresFor(c, crypto, v.client_id, today);
        if (age === "minor") throw new HttpError(403, "adults_only", "Measurements are only for people 18 or older. Clear them to finish.");
        if (age === "ask" && !content.adult) throw new HttpError(400, "invalid_input", "Measurements are only for people 18 or older. Tick the box to say they are, or clear the numbers.");
        await c.query("INSERT INTO fitness_people (client_id, business_id, adult_at) VALUES ($1,$2,now()) ON CONFLICT (client_id) DO UPDATE SET adult_at = COALESCE(fitness_people.adult_at, now())", [v.client_id, m.businessId]);
        await c.query("INSERT INTO fitness_measures (business_id, client_id, day, body_enc, added_by) VALUES ($1,$2,$3,$4,$5)", [m.businessId, v.client_id, v.visit_date, crypto.encrypt(JSON.stringify(content.body)), m.userId]);
      }
      // Into their Workouts history, in the order done, at the visit's time. A set logged there already keeps its id: changed, never doubled.
      const start = v.appointment_id ? (await c.query<{ start_minute: number }>("SELECT start_minute FROM appointments WHERE id = $1", [v.appointment_id])).rows[0]!.start_minute : 12 * 60;
      const at = Math.min(visitStartsAt(v.visit_date, start, timezone), Date.now());
      let sets = 0;
      for (const e of content.exercises) {
        if (!e.exerciseId) continue;
        for (const s of e.sets) {
          const save = (id: string) =>
            c.query(
              `INSERT INTO fitness_sets (id, business_id, client_id, exercise_id, done_at, day, set_enc, logged_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT (id) DO UPDATE SET set_enc = EXCLUDED.set_enc WHERE fitness_sets.client_id = EXCLUDED.client_id AND fitness_sets.exercise_id = EXCLUDED.exercise_id AND fitness_sets.day = EXCLUDED.day`,
              [id, m.businessId, v.client_id, e.exerciseId, new Date(at + sets * 1000), v.visit_date, crypto.encrypt(JSON.stringify(cleanSet(e.measure, s.set))), m.userId],
            );
          if (!(await save(s.id)).rowCount) await save(randomUUID());
          sets++;
        }
      }
      // With no trainer yet, the person who trained them is: that's what opens Workouts to a client without a membership.
      const trainer = await c.query(
        `INSERT INTO fitness_trainers (client_id, user_id, business_id, created_by) SELECT $1,$2,$3,$2 FROM businesses b
          WHERE b.id = $3 AND b.workouts_on AND NOT EXISTS (SELECT 1 FROM fitness_trainers t JOIN memberships k ON k.business_id = t.business_id AND k.user_id = t.user_id WHERE t.client_id = $1) ON CONFLICT DO NOTHING`,
        [v.client_id, m.userId, m.businessId],
      );
      await c.query("UPDATE training_visits SET content_enc = $2, finished_at = now(), finished_by = $3, updated_at = now() WHERE id = $1", [v.id, crypto.encrypt(JSON.stringify(content)), m.userId]);
      return { sets, measured, trainer: !!trainer.rowCount };
    });
    await audit(req, m, "training_visit.finish", seen.id, { sets: done.sets, measured: done.measured, becameTrainer: done.trainer });
    return { ok: true, sets: done.sets };
  });

  app.post<PV>("/api/businesses/:id/training-visits/:visitId/additions", async (req, reply) => {
    const m = await writer(req, req.params.id);
    const v = await load(m, req.params.visitId);
    if (!v.finished_at) throw new HttpError(409, "not_finished", "Change the form instead; additions are for finished forms.");
    const b = z.object({ text: z.string().trim().min(1, "Write what to add.").max(5000) }).parse(req.body);
    await db.query("INSERT INTO training_visit_additions (business_id, visit_id, author_user_id, text_enc) VALUES ($1,$2,$3,$4)", [m.businessId, v.id, m.userId, crypto.encrypt(b.text)]);
    await audit(req, m, "training_visit.addition", v.id);
    return reply.status(201).send({ ok: true });
  });

  app.delete<PV>("/api/businesses/:id/training-visits/:visitId", async (req) => {
    const m = await writer(req, req.params.id);
    const v = await load(m, req.params.visitId);
    if (v.finished_at) throw new HttpError(409, "note_signed", "Finished forms can't be deleted.");
    await db.query("DELETE FROM training_visits WHERE id = $1", [v.id]);
    await audit(req, m, "training_visit.delete_draft", v.id);
    return { ok: true };
  });
}
