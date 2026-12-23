import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { EMPTY_SOAP, can, occurrenceDays, fillFromForm, formIsNewSince, formatDiagnosis, readyToSign, soapTemplateFor, toDay, validateSoap, type HealthHistory, type Recurrence, type SoapContent, type SoapTemplateId, type TrainingVisit, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { billsInsurance, claimFromNote, type NoteClaim } from "../claim-start.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { seesFullClient, requireFullClient, canSeeClient, requireClient, openEmergencyAccess } from "../client-access.js";
import { visitKinds } from "../training.js";
import { inTransaction } from "./scheduling.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const contentSchema = z.object({
  subjective: z.string().max(10_000).default(""),
  objective: z.string().max(10_000).default(""),
  assessment: z.string().max(10_000).default(""),
  plan: z.string().max(10_000).default(""),
  areas: z.array(z.string()).max(60).default([]),
  pressure: z.string().default(""),
  techniques: z.array(z.string().max(60)).max(30).default([]),
  painBefore: z.number().int().nullable().default(null),
  painAfter: z.number().int().nullable().default(null),
  template: z.enum(["massage", "chiropractic", "physical_therapy", "acupuncture"]).optional(),
  extra: z.record(z.string().max(40), z.union([z.string().max(10_000), z.array(z.string().max(60)).max(40)])).optional(),
  // Body map (2026-12-20): checked in full by validateSoap.
  marks: z.array(z.object({ region: z.string().max(40), kind: z.string().max(20), note: z.string().max(200).optional(), x: z.number().optional(), y: z.number().optional() })).max(60).optional(),
  strokes: z.array(z.array(z.tuple([z.number(), z.number()])).max(400)).max(40).optional(),
  // Written parts still as copied from the last visit (2026-12-20): checked by validateSoap.
  copied: z.array(z.string().max(60)).max(30).optional(),
  // For the insurance claim (2026-12-22): checked by validateSoap.
  billing: z.object({
    diagnoses: z.array(z.string().max(12)).max(12),
    services: z.array(z.object({ id: z.uuid(), code: z.string().max(5), modifiers: z.array(z.string().max(2)).max(4), label: z.string().max(120) })).max(20),
  }).optional(),
});

export async function registerNotes(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function writer(req: FastifyRequest, businessId: string) {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!can(m.role, "notes:write")) throw new HttpError(403, "forbidden");
    return m;
  }

  /** The note's template stays the one it started with (the author's specialty), whatever is sent. */
  function parseContent(raw: unknown, template: SoapTemplateId): SoapContent {
    const c = contentSchema.parse(raw) as SoapContent;
    if (template === "massage") delete c.template;
    else c.template = template;
    if (!c.extra || !Object.keys(c.extra).length) delete c.extra;
    if (c.copied && !c.copied.length) delete c.copied;
    if (c.billing) {
      c.billing.diagnoses = c.billing.diagnoses.map(formatDiagnosis);
      if (!c.billing.diagnoses.length && !c.billing.services.length) delete c.billing;
    }
    if (c.marks) {
      c.marks = c.marks.map((m) => ({ region: m.region, kind: m.kind, ...(m.note?.trim() ? { note: m.note.trim() } : {}), ...(m.x !== undefined && m.y !== undefined ? { x: Math.round(m.x * 10) / 10, y: Math.round(m.y * 10) / 10 } : {}) }));
      if (!c.marks.length) delete c.marks;
    }
    if (c.strokes) {
      c.strokes = c.strokes.map((line) => line.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as [number, number]));
      if (!c.strokes.length) delete c.strokes;
    }
    const problem = validateSoap(c);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    return c;
  }

  async function names(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const { rows } = await db.query("SELECT id, name_enc FROM users WHERE id = ANY($1)", [ids]);
    return new Map(rows.map((r) => [r.id, crypto.decrypt(r.name_enc)]));
  }

  async function loadNote(businessId: string, noteId: string) {
    const id = z.uuid().safeParse(noteId);
    if (!id.success) throw new HttpError(404, "not_found");
    const n = (await db.query("SELECT * FROM soap_notes WHERE id = $1 AND business_id = $2", [id.data, businessId])).rows[0];
    if (!n) throw new HttpError(404, "not_found");
    return n;
  }

  /** A note whose client the person may see (otherwise "not found"). */
  async function loadVisibleNote(m: { businessId: string; userId: string }, noteId: string) {
    const n = await loadNote(m.businessId, noteId);
    // SOAP notes are clinical: only people who see the client's whole record (never the front desk).
    await requireFullClient(db, m, n.client_id);
    return n;
  }

  /**
   * The client's latest health history, when it's new since their last note of this specialty and was
   * signed by the visit's day: its marks and words start the note (owner, 2026-12-22). Null otherwise.
   */
  async function fromNewForm(businessId: string, clientId: string, visitDate: string | null, blank: SoapContent): Promise<{ formId: string; content: SoapContent } | null> {
    const form = (
      await db.query("SELECT id, signed_date, signed_at, content_enc FROM intake_forms WHERE business_id = $1 AND client_id = $2 AND kind = 'health_history' ORDER BY signed_at DESC LIMIT 1", [businessId, clientId])
    ).rows[0];
    if (!form || (visitDate && form.signed_date > visitDate)) return null;
    const earlier = (await db.query("SELECT visit_date, created_at, content_enc FROM soap_notes WHERE business_id = $1 AND client_id = $2 ORDER BY created_at DESC", [businessId, clientId])).rows;
    const used = earlier.some(
      (n) =>
        !formIsNewSince({ signedDate: form.signed_date, signedAt: form.signed_at }, { visitDate: n.visit_date, createdAt: n.created_at }) &&
        ((JSON.parse(crypto.decrypt(n.content_enc)) as SoapContent).template ?? "massage") === (blank.template ?? "massage"),
    );
    if (used) return null;
    const content = fillFromForm(blank, JSON.parse(crypto.decrypt(form.content_enc)) as HealthHistory, form.signed_date);
    return content && !validateSoap(content) ? { formId: form.id, content } : null;
  }

  /** Starts a note, for a visit or on its own. One note per visit. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/notes", async (req, reply) => {
    const m = await writer(req, req.params.id);
    const b = z.object({ clientId: z.uuid(), appointmentId: z.uuid().nullable().optional(), visitDate: date.nullable().optional(), content: z.unknown().optional() }).parse(req.body);
    if (!(await seesFullClient(db, m.businessId, m.userId, b.clientId))) {
      throw new HttpError(400, "invalid_input", "Choose a client from this business.");
    }
    if (b.appointmentId) {
      const a = (
        await db.query<{ client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }>(
          "SELECT client_id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments WHERE id = $1 AND business_id = $2",
          [b.appointmentId, m.businessId],
        )
      ).rows[0];
      const d = b.visitDate ? toDay(b.visitDate) : NaN;
      if (!a || a.client_id !== b.clientId || !b.visitDate || !occurrenceDays({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, d, d + 1).length) {
        throw new HttpError(400, "invalid_input", "There is no such visit for this client.");
      }
      const existing = await db.query("SELECT id FROM soap_notes WHERE appointment_id = $1 AND visit_date = $2", [b.appointmentId, b.visitDate]);
      if (existing.rowCount) throw Object.assign(new HttpError(409, "note_exists", "This visit already has a note."), { noteId: existing.rows[0].id });
    }
    // Chiropractors, physical therapists and acupuncturists get their specialty's note (owner, 2026-12-14).
    const specialty = (await db.query<{ specialty: string | null }>("SELECT specialty FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId])).rows[0]?.specialty;
    let content = parseContent(b.content ?? EMPTY_SOAP, soapTemplateFor(specialty));
    const filled = b.content === undefined ? await fromNewForm(m.businessId, b.clientId, b.appointmentId ? b.visitDate! : null, content) : null;
    if (filled) content = filled.content;
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO soap_notes (business_id, client_id, appointment_id, visit_date, author_user_id, content_enc) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [m.businessId, b.clientId, b.appointmentId ?? null, b.appointmentId ? b.visitDate : null, m.userId, crypto.encrypt(JSON.stringify(content))],
    );
    await recordAudit(db, { action: "note.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: rows[0]!.id, ip: req.ip });
    if (filled) await recordAudit(db, { action: "intake.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: filled.formId, ip: req.ip, metadata: { for: "fill_note" } });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  app.get<{ Params: { id: string; noteId: string } }>("/api/businesses/:id/notes/:noteId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const n = await loadVisibleNote(m, req.params.noteId);
    const addenda = (await db.query("SELECT author_user_id, text_enc, created_at FROM soap_addenda WHERE note_id = $1 ORDER BY created_at", [n.id])).rows;
    const who = await names([n.author_user_id, n.signed_by, ...addenda.map((a) => a.author_user_id)].filter(Boolean));
    const client = (await db.query("SELECT name_enc FROM clients WHERE id = $1", [n.client_id])).rows[0];
    await recordAudit(db, { action: "note.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: n.id, ip: req.ip });
    return {
      id: n.id,
      clientId: n.client_id,
      clientName: crypto.decrypt(client.name_enc),
      appointmentId: n.appointment_id,
      visitDate: n.visit_date,
      createdAt: n.created_at,
      updatedAt: n.updated_at,
      author: who.get(n.author_user_id) ?? "",
      signedAt: n.signed_at,
      signedBy: n.signed_by ? who.get(n.signed_by) ?? "" : null,
      content: JSON.parse(crypto.decrypt(n.content_enc)) as SoapContent,
      addenda: addenda.map((a) => ({ author: who.get(a.author_user_id) ?? "", text: crypto.decrypt(a.text_enc), createdAt: a.created_at })),
      canWrite: can(m.role, "notes:write"),
    };
  });

  /**
   * Body maps to compare with (owner, 2026-12-20): the client's last note before this one, and where
   * the client marked it hurts on their latest health history. Each read is in the audit log (ids only).
   */
  app.get<{ Params: { id: string; noteId: string } }>("/api/businesses/:id/notes/:noteId/compare", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const n = await loadVisibleNote(m, req.params.noteId);
    const prev = (
      await db.query(
        `SELECT id, visit_date, created_at, content_enc FROM soap_notes
          WHERE business_id = $1 AND client_id = $2 AND id <> $3 AND (COALESCE(visit_date, created_at::date::text) < $4 OR (COALESCE(visit_date, created_at::date::text) = $4 AND created_at < $5))
          ORDER BY COALESCE(visit_date, created_at::date::text) DESC, created_at DESC LIMIT 1`,
        [m.businessId, n.client_id, n.id, n.visit_date ?? new Date(n.created_at).toISOString().slice(0, 10), n.created_at],
      )
    ).rows[0];
    const form = (
      await db.query("SELECT id, signed_date, content_enc FROM intake_forms WHERE business_id = $1 AND client_id = $2 AND kind = 'health_history' ORDER BY signed_at DESC LIMIT 1", [m.businessId, n.client_id])
    ).rows[0];
    let lastVisit = null;
    if (prev) {
      const c = JSON.parse(crypto.decrypt(prev.content_enc)) as SoapContent;
      if (c.areas.length || c.marks?.length || c.strokes?.length) {
        lastVisit = { date: prev.visit_date ?? new Date(prev.created_at).toISOString().slice(0, 10), areas: c.areas, marks: c.marks ?? [], strokes: c.strokes ?? [] };
        await recordAudit(db, { action: "note.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: prev.id, ip: req.ip, metadata: { for: "compare" } });
      }
    }
    let intake = null;
    if (form) {
      const marks = (JSON.parse(crypto.decrypt(form.content_enc)) as { painMarks?: unknown[] }).painMarks ?? [];
      if (marks.length) {
        intake = { date: form.signed_date, marks };
        await recordAudit(db, { action: "intake.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: form.id, ip: req.ip, metadata: { for: "compare" } });
      }
    }
    // Start from the last visit's note (owner, 2026-12-20): the client's latest signed note of the
    // same specialty, before this one, whoever wrote it. Drafts only.
    let startFrom = null;
    if (!n.signed_at) {
      const template = (JSON.parse(crypto.decrypt(n.content_enc)) as SoapContent).template ?? "massage";
      const signed = (
        await db.query(
          `SELECT id, visit_date, created_at, content_enc FROM soap_notes
            WHERE business_id = $1 AND client_id = $2 AND id <> $3 AND signed_at IS NOT NULL
              AND (COALESCE(visit_date, created_at::date::text) < $4 OR (COALESCE(visit_date, created_at::date::text) = $4 AND created_at < $5))
            ORDER BY COALESCE(visit_date, created_at::date::text) DESC, created_at DESC LIMIT 20`,
          [m.businessId, n.client_id, n.id, n.visit_date ?? new Date(n.created_at).toISOString().slice(0, 10), n.created_at],
        )
      ).rows;
      for (const r of signed) {
        const c = JSON.parse(crypto.decrypt(r.content_enc)) as SoapContent;
        if ((c.template ?? "massage") !== template) continue;
        delete c.copied;
        delete c.fromForm;
        startFrom = { date: r.visit_date ?? new Date(r.created_at).toISOString().slice(0, 10), content: c };
        await recordAudit(db, { action: "note.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: r.id, ip: req.ip, metadata: { for: "start_from" } });
        break;
      }
    }
    // What can be picked for the insurance claim, where the business bills insurance.
    const billing =
      !n.signed_at && (await billsInsurance(db, m.businessId))
        ? {
            codes: (await db.query("SELECT id, code, modifiers, label FROM procedure_codes WHERE business_id = $1 ORDER BY code, created_at", [m.businessId])).rows,
            insured: !!(await db.query("SELECT 1 FROM client_policies WHERE client_id = $1 AND ended_at IS NULL", [n.client_id])).rowCount,
          }
        : null;
    return { lastVisit, intake, startFrom, billing };
  });

  /** Saves a draft. Signed notes cannot be changed (the database refuses too). */
  app.put<{ Params: { id: string; noteId: string } }>("/api/businesses/:id/notes/:noteId", async (req) => {
    const m = await writer(req, req.params.id);
    const n = await loadVisibleNote(m, req.params.noteId);
    if (n.signed_at) throw new HttpError(409, "note_signed", "This note is signed and cannot be changed. Add an addendum instead.");
    const stored = JSON.parse(crypto.decrypt(n.content_enc)) as SoapContent;
    const content = parseContent((req.body as { content?: unknown })?.content, stored.template ?? "massage");
    // What came from the client's form is the server's to say, not the page's.
    if (stored.fromForm) content.fromForm = stored.fromForm;
    await db.query("UPDATE soap_notes SET content_enc = $2, updated_at = now() WHERE id = $1", [n.id, crypto.encrypt(JSON.stringify(content))]);
    // Saved as it's typed (owner, 2026-12-20): every save is in the audit log; "auto" marks those.
    const auto = (req.body as { auto?: unknown })?.auto === true;
    await recordAudit(db, { action: "note.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: n.id, ip: req.ip, ...(auto ? { metadata: { auto: true } } : {}) });
    return { ok: true };
  });

  app.post<{ Params: { id: string; noteId: string } }>("/api/businesses/:id/notes/:noteId/sign", async (req) => {
    const m = await writer(req, req.params.id);
    const n = await loadVisibleNote(m, req.params.noteId);
    if (n.signed_at) throw new HttpError(409, "note_signed", "This note is already signed.");
    const content = JSON.parse(crypto.decrypt(n.content_enc)) as SoapContent;
    const problem = readyToSign(content);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    // "From last visit" flags are for the draft only; the signed note keeps none.
    if (content.copied) {
      delete content.copied;
      await db.query("UPDATE soap_notes SET content_enc = $2 WHERE id = $1 AND signed_at IS NULL", [n.id, crypto.encrypt(JSON.stringify(content))]);
    }
    const claim = await inTransaction(db, async (c): Promise<NoteClaim> => {
      const r = await c.query("UPDATE soap_notes SET signed_at = now(), signed_by = $2 WHERE id = $1 AND signed_at IS NULL", [n.id, m.userId]);
      if (!r.rowCount) throw new HttpError(409, "note_signed", "This note is already signed.");
      // The draft claim from what was picked in the note (owner, 2026-12-22). A person checks and sends it.
      return claimFromNote(c, crypto, { id: n.id, businessId: m.businessId, clientId: n.client_id, appointmentId: n.appointment_id, visitDate: n.visit_date, authorId: n.author_user_id, content });
    });
    await recordAudit(db, { action: "note.sign", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: n.id, ip: req.ip });
    if (typeof claim === "object") await recordAudit(db, { action: "insurance.claim_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "claim", resourceId: claim.id, ip: req.ip, metadata: { from: "note" } });
    return { ok: true, claim };
  });

  app.post<{ Params: { id: string; noteId: string } }>("/api/businesses/:id/notes/:noteId/addenda", async (req, reply) => {
    const m = await writer(req, req.params.id);
    const n = await loadVisibleNote(m, req.params.noteId);
    if (!n.signed_at) throw new HttpError(409, "note_not_signed", "Edit the draft instead; addenda are for signed notes.");
    const { text } = z.object({ text: z.string().trim().min(1, "Write the addendum.").max(5000) }).parse(req.body);
    await db.query("INSERT INTO soap_addenda (note_id, author_user_id, text_enc) VALUES ($1,$2,$3)", [n.id, m.userId, crypto.encrypt(text)]);
    await recordAudit(db, { action: "note.addendum", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: n.id, ip: req.ip });
    return reply.status(201).send({ ok: true });
  });

  /** Deletes an unsigned draft (signed notes are kept forever). */
  app.delete<{ Params: { id: string; noteId: string } }>("/api/businesses/:id/notes/:noteId", async (req) => {
    const m = await writer(req, req.params.id);
    const n = await loadVisibleNote(m, req.params.noteId);
    if (n.signed_at) throw new HttpError(409, "note_signed", "Signed notes cannot be deleted.");
    await db.query("DELETE FROM soap_notes WHERE id = $1", [n.id]);
    await recordAudit(db, { action: "note.delete_draft", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "note", resourceId: n.id, ip: req.ip });
    return { ok: true };
  });

  /** A client's details and their notes, newest first. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = z.uuid().safeParse(req.params.clientId);
    if (!clientId.success) throw new HttpError(404, "not_found");
    await requireClient(db, m, clientId.data);
    // The front desk sees name, contact and attendance; never the notes.
    const full = await seesFullClient(db, m.businessId, m.userId, clientId.data);
    const c = (
      await db.query("SELECT id, name_enc, phone_enc, email_enc, email_reminders, marketing_emails, birthday_enc, birth_date_enc, referred_by, text_ok, multi_booking FROM clients WHERE id = $1 AND business_id = $2", [clientId.data, m.businessId])
    ).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    const notes = (
      full
        ? await db.query("SELECT id, visit_date, created_at, signed_at, content_enc FROM soap_notes WHERE client_id = $1 ORDER BY COALESCE(visit_date, to_char(created_at, 'YYYY-MM-DD')) DESC, created_at DESC", [c.id])
        : { rows: [] as Array<{ id: string; visit_date: string | null; created_at: Date; signed_at: Date | null; content_enc: string }> }
    ).rows;
    // The trainer's forms for personal training visits (owner, 2026-12-23).
    const visitForms = full ? (await db.query<{ id: string; visit_date: string; finished_at: Date | null; content_enc: string }>("SELECT id, visit_date, finished_at, content_enc FROM training_visits WHERE client_id = $1 ORDER BY visit_date DESC, created_at DESC", [c.id])).rows : [];
    // No-shows and late cancellations, newest first (dates only).
    const outcomes = (
      await db.query<{ id: string; visit_date: string; kind: "no_show" | "late_cancel"; fee_cents: number; fee_status: string }>(
        "SELECT id, visit_date, kind, fee_cents, fee_status FROM visit_outcomes WHERE client_id = $1 ORDER BY visit_date DESC",
        [c.id],
      )
    ).rows;
    // Opened through emergency access: the view says so, for the owner's review.
    const emergency = await openEmergencyAccess(db, m.businessId, m.userId, c.id);
    await recordAudit(db, {
      action: "client.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: c.id, ip: req.ip,
      ...(emergency ? { metadata: { emergencyAccessId: emergency.id } } : {}),
    });
    const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
    return {
      id: c.id,
      name: dec(c.name_enc),
      phone: dec(c.phone_enc),
      email: dec(c.email_enc),
      emailReminders: c.email_reminders,
      /** The client agreed to text reminders. */
      textOk: c.text_ok,
      marketingEmails: c.marketing_emails,
      /** An organization: staff may book it at overlapping times with different staff. */
      multiBooking: c.multi_booking,
      /** "MM-DD", or "" when not added. */
      birthday: dec(c.birthday_enc),
      /** The whole date of birth they gave in the client portal to book their own classes, or "". */
      birthDate: dec(c.birth_date_enc),
      /** Who referred them (their name only if you may see that client). */
      referredBy: c.referred_by ? { id: c.referred_by as string, name: (await canSeeClient(db, m.businessId, m.userId, c.referred_by)) ? dec((await db.query("SELECT name_enc FROM clients WHERE id = $1", [c.referred_by])).rows[0]?.name_enc ?? null) : "Another client" } : null,
      /** Front desk view: name, contact, attendance and payments only. */
      limited: !full,
      /** Open through emergency access (until when), or null. */
      emergency,
      noShows: outcomes.filter((o) => o.kind === "no_show").map((o) => o.visit_date),
      lateCancels: outcomes.filter((o) => o.kind === "late_cancel").map((o) => o.visit_date),
      fees: outcomes.filter((o) => o.fee_status !== "none").map((o) => ({ id: o.id, kind: o.kind, date: o.visit_date, cents: o.fee_cents, status: o.fee_status })),
      comesFor: await visitKinds(db, m.businessId, c.id, utcToZoned(Date.now(), (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone).date),
      visitForms: visitForms.map((v) => {
        const content = JSON.parse(crypto.decrypt(v.content_enc)) as TrainingVisit;
        return { id: v.id, date: v.visit_date, finished: v.finished_at !== null, preview: (content.notes || content.exercises.map((e) => e.name).join(", ")).slice(0, 120) };
      }),
      notes: notes.map((n) => {
        const content = JSON.parse(crypto.decrypt(n.content_enc)) as SoapContent;
        return {
          id: n.id,
          date: n.visit_date ?? new Date(n.created_at).toISOString().slice(0, 10),
          signed: n.signed_at !== null,
          preview: (content.subjective || content.assessment || content.plan || content.objective).slice(0, 120),
        };
      }),
    };
  });
}
