import { birthdayFromForm, getsBirthdayEmail } from "../form-birthdays.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  CONDITIONS,
  CUSTOM_QUESTION_KINDS,
  DEFAULT_CONSENT_TEXT,
  DEFAULT_TRAINING_CONSENT_TEXT,
  DEFAULT_BEAUTY_CONSENT_TEXT, beautyFlags, beautyIntakeProblems, cleanBeautyIntake, type BeautyIntake,
  cleanCustomQuestions,
  customAnswerProblems,
  customAnswerRecords,
  customQuestionsProblem,
  type CustomAnswer,
  type CustomQuestion,
  INTAKE_KINDS,
  PRESSURE_CHOICES,
  brandPalette,
  can,
  cautionConditions,
  consentProblems,
  healthHistoryDue,
  healthHistoryProblems,
  cleanTrainingIntake, screeningFlags, trainingIntakeProblems, SCREENING, type TrainingIntake,
  signatureProblems,
  utcToZoned,
  DEFAULT_INSURANCE_PERMISSION, EMPTY_PERSON, MAX_CARDS_PER_FORM, cleanInsuranceIntake, companyKey, insuranceIntakeProblems, policyDetailsOf, sameInsurance,
  type ClaimPerson, type InsuranceIntake, type PolicyDetails,
  type Consent,
  type HealthHistory,
  type IntakeKind,
  type Signature, reachBy } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendClientMail } from "../email.js";
import { formsNeeded, publicBase } from "../intake-links.js";
import { visitKinds } from "../training.js";
import { beautyOn, patchTestFromForm } from "../beauty.js";
import { requireFullClient, seesFullClient, requireClient } from "../client-access.js";
import { billsInsurance } from "../claim-start.js";
import { jpegSize } from "../social.js";
import { inTransaction } from "./scheduling.js";

const kindSchema = z.enum(["health_history", "training", "beauty", "consent", "training_consent", "insurance"]);
const healthHistorySchema = z.object({
  dateOfBirth: z.string().max(10),
  emergencyName: z.string().max(200),
  emergencyPhone: z.string().max(60),
  reason: z.string().max(4000),
  painAreas: z.string().max(4000),
  pressure: z.enum(PRESSURE_CHOICES),
  hadMassageBefore: z.boolean().nullable(),
  conditions: z.array(z.string().max(40)).max(CONDITIONS.length),
  conditionDetails: z.string().max(4000),
  medications: z.string().max(4000),
  allergies: z.string().max(4000),
  physicianCare: z.string().max(4000),
  other: z.string().max(4000),
  /** Where it hurts, tapped on a body map (2026-12-20; optional). Checked in full by healthHistoryProblems. */
  painMarks: z.array(z.object({ region: z.string().max(40), kind: z.string().max(20), x: z.number().optional(), y: z.number().optional() })).max(60).optional(),
});
/** The personal training form (owner, 2026-12-23). Checked in full by trainingIntakeProblems. */
const trainingSchema = z.object({
  dateOfBirth: z.string().max(10),
  emergencyName: z.string().max(200),
  emergencyPhone: z.string().max(60),
  goals: z.array(z.string().max(30)).max(10),
  goalDetails: z.string().max(4000),
  targetDate: z.string().max(10),
  experience: z.string().max(30),
  pastTraining: z.string().max(4000),
  activity: z.string().max(30),
  screening: z.partialRecord(z.enum(SCREENING.map((q) => q.id)), z.boolean()),
  screeningDetails: z.string().max(4000),
  medications: z.string().max(4000),
  injuries: z.string().max(4000),
  painMarks: z.array(z.object({ region: z.string().max(40), kind: z.string().max(20), x: z.number().optional(), y: z.number().optional() })).max(60),
  other: z.string().max(4000),
});
/** The beauty form (owner, 2026-12-24). Checked in full by beautyIntakeProblems. */
const beautySchema = z.object({
  allergies: z.array(z.string().max(30)).max(20),
  allergyDetails: z.string().max(4000),
  conditions: z.array(z.string().max(30)).max(20),
  conditionDetails: z.string().max(4000),
  medicines: z.array(z.string().max(30)).max(20),
  medicineDetails: z.string().max(4000),
  reactedBefore: z.boolean().nullable(),
  reactionDetails: z.string().max(4000),
  patchTest: z.boolean().nullable(),
  patchTestDate: z.string().max(10),
  patchTestReacted: z.boolean().nullable(),
  other: z.string().max(4000),
});
const signatureSchema = z.object({
  name: z.string().max(200),
  signer: z.enum(["client", "guardian"]),
  relationship: z.string().max(80),
  /** The client chooses to type their name or draw (owner, 2026-12-14). */
  method: z.enum(["typed", "drawn"]).optional(),
  drawing: z.string().max(40_000).optional(),
});
const questionSchema = z.object({
  id: z.string().max(20),
  kind: z.enum(CUSTOM_QUESTION_KINDS),
  label: z.string().max(400),
  options: z.array(z.string().max(200)).max(20).default([]),
  required: z.boolean().default(false),
});
const short = (n: number) => z.string().max(n);
const insuredPerson = z.object({ lastName: short(40), firstName: short(40), middle: short(20), dob: short(10), sex: z.enum(["M", "F", ""]), address: short(80), city: short(40), state: short(2), zip: short(10), phone: short(30) });
const insuranceSchema = z.object({
  using: z.boolean().nullable(),
  person: insuredPerson,
  policies: z.array(z.object({ company: short(80), memberId: short(40), group: short(40), planName: short(60), claimNumber: short(40), relationship: z.enum(["self", "spouse", "child", "other"]), insured: insuredPerson })).max(2),
  accident: z.object({ kind: z.enum(["", "none", "auto", "work", "other"]), date: short(10), state: short(2) }),
  permissionAgreed: z.boolean(),
  /** Photos of the cards (JPEG, made smaller on the phone). */
  cards: z.array(z.object({ policy: z.union([z.literal(0), z.literal(1)]), side: z.enum(["front", "back"]), image: z.string().max(3_000_000) })).max(MAX_CARDS_PER_FORM).default([]),
});
/** Wrong dates of birth allowed per link before "Fill in what you have" stops. */
const PREFILL_TRIES = 5;
const submitSchema = z.object({
  token: z.string().min(20).max(100),
  healthHistory: healthHistorySchema.optional(),
  training: trainingSchema.optional(),
  beauty: beautySchema.optional(),
  beautyConsent: z.object({ agreed: z.boolean(), privacyNoticeReceived: z.boolean(), shareWithPractice: z.boolean().optional() }).optional(),
  consent: z.object({ agreed: z.boolean(), privacyNoticeReceived: z.boolean(), shareWithPractice: z.boolean().optional() }).optional(),
  trainingConsent: z.object({ agreed: z.boolean(), privacyNoticeReceived: z.boolean(), shareWithPractice: z.boolean().optional() }).optional(),
  insurance: insuranceSchema.optional(),
  signature: signatureSchema,
  /** Answers to the owner's own questions, by question id. */
  customAnswers: z.record(z.string().max(20), z.union([z.boolean(), z.string().max(4000), z.array(z.string().max(200)).max(20), z.null()])).optional(),
});

/** Why the forms could not be accepted, by field, in the client's words. */
class FormProblems extends HttpError {
  constructor(readonly problems: Record<string, string>) {
    super(400, "form_problems", "Some answers need attention.");
  }
}

/**
 * Intake forms (health history and consent). Staff see and request them; clients
 * fill them in through a private link or on the business's device. The link's
 * token travels in request bodies (the page keeps it after "#", which browsers
 * never send), so it does not appear in URLs, logs or referrers. Only its SHA-256
 * is stored.
 */
export async function registerIntake(
  app: FastifyInstance,
  { db, crypto, submitLimit = 10, publicUrl }: { db: Db; crypto: FieldCrypto; submitLimit?: number; publicUrl?: string },
): Promise<void> {
  const businessToday = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };
  const consentText = (b: { intake_consent_text: string | null }) => b.intake_consent_text ?? DEFAULT_CONSENT_TEXT;
  const trainingConsentText = (b: { intake_training_consent_text: string | null }) => b.intake_training_consent_text ?? DEFAULT_TRAINING_CONSENT_TEXT;
  const beautyConsentText = (b: { intake_beauty_consent_text: string | null }) => b.intake_beauty_consent_text ?? DEFAULT_BEAUTY_CONSENT_TEXT;
  const doesTraining = async (businessId: string) => !!(await db.query("SELECT 1 FROM services WHERE business_id = $1 AND training AND active LIMIT 1", [businessId])).rowCount;

  /** Staff who can ask for or take forms: they see client details and book visits. */
  const canTakeForms = async (req: FastifyRequest, businessId: string) => {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!can(m.role, "schedule:write")) throw new HttpError(403, "forbidden");
    return m;
  };

  // ---- Insurance (owner, 2026-12-22) ---------------------------------------------------
  const insuranceText = (b: { intake_insurance_text: string | null }) => b.intake_insurance_text ?? DEFAULT_INSURANCE_PERMISSION;
  const cardsOf = async (formId: string) =>
    (await db.query<{ id: string; policy: 0 | 1; side: "front" | "back" }>("SELECT id, policy, side FROM intake_cards WHERE form_id = $1 ORDER BY policy, side DESC", [formId])).rows;

  /** The client's details and coverage as they are now, and the dates of birth on record for them. */
  async function insuranceOnFile(clientId: string, q: Pick<Db, "query"> = db) {
    const billing = (await q.query("SELECT details_enc FROM client_billing WHERE client_id = $1", [clientId])).rows[0];
    const policies = (
      await q.query("SELECT p.id, p.payer_id, p.rank, p.details_enc, y.name FROM client_policies p JOIN insurance_payers y ON y.id = p.payer_id WHERE p.client_id = $1 AND p.ended_at IS NULL ORDER BY p.rank, p.created_at", [clientId])
    ).rows.map((p) => ({ id: p.id as string, payerId: p.payer_id as string, rank: p.rank as 1 | 2, company: p.name as string, details: JSON.parse(crypto.decrypt(p.details_enc)) as PolicyDetails }));
    const person = billing ? (JSON.parse(crypto.decrypt(billing.details_enc)) as ClaimPerson) : null;
    let dobs: string[] = [];
    if (person || policies.length) {
      const hh = (await q.query("SELECT content_enc FROM intake_forms WHERE client_id = $1 AND kind IN ('health_history','training') ORDER BY signed_at DESC LIMIT 1", [clientId])).rows[0];
      dobs = [person?.dob, hh && (JSON.parse(crypto.decrypt(hh.content_enc)) as HealthHistory).dateOfBirth].filter((d): d is string => !!d);
    }
    return { person, policies, dobs };
  }

  const waitingForm = async (q: Pick<Db, "query">, clientId: string, lock = false) => {
    const f = (
      await q.query(`SELECT f.id, f.signed_date, f.content_enc FROM intake_forms f JOIN intake_insurance_checks k ON k.form_id = f.id WHERE f.client_id = $1 AND k.status = 'waiting' ORDER BY f.signed_at DESC LIMIT 1${lock ? " FOR UPDATE OF k" : ""}`, [clientId])
    ).rows[0];
    return f ? { id: f.id as string, date: f.signed_date as string, answers: JSON.parse(crypto.decrypt(f.content_enc)) as InsuranceIntake } : null;
  };

  /** Insurance a client typed that's waiting to be compared with the card. The front desk may do this: it holds no diagnosis or note. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/insurance-check", async (req) => {
    const m = await canTakeForms(req, req.params.id);
    const clientId = clientIdParam(req.params.clientId);
    await assertClient(m, clientId);
    const f = (await billsInsurance(db, m.businessId)) ? await waitingForm(db, clientId) : null;
    if (!f) return { waiting: null };
    const payers = (await db.query<{ id: string; name: string }>("SELECT id, name FROM insurance_payers WHERE business_id = $1 AND archived_at IS NULL ORDER BY lower(name)", [m.businessId])).rows;
    const file = await insuranceOnFile(clientId);
    await recordAudit(db, { action: "intake.insurance_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: f.id, ip: req.ip });
    return {
      waiting: {
        formId: f.id, date: f.date, answers: f.answers, cards: await cardsOf(f.id), payers,
        matches: f.answers.policies.map((p) => payers.find((y) => companyKey(y.name) === companyKey(p.company))?.id ?? null),
        /** Coverage that ends when the client says they pay themselves, and a second one the form doesn't mention (kept). */
        ends: f.answers.using ? [] : file.policies.map((p) => p.company),
        keeps: f.answers.policies.length === 1 ? (file.policies.find((p) => p.rank === 2)?.company ?? null) : null,
      },
    };
  });

  app.post<{ Params: { id: string; clientId: string; formId: string } }>("/api/businesses/:id/clients/:clientId/insurance-check/:formId", async (req) => {
    const m = await canTakeForms(req, req.params.id);
    const clientId = clientIdParam(req.params.clientId);
    const formId = clientIdParam(req.params.formId);
    await assertClient(m, clientId);
    const b = z.object({ use: z.boolean(), payerIds: z.array(z.uuid().nullable()).max(2) }).parse(req.body);
    if (!(await billsInsurance(db, m.businessId))) throw new HttpError(404, "not_found");
    await inTransaction(db, async (c) => {
      const f = await waitingForm(c, clientId, true);
      if (!f || f.id !== formId) throw new HttpError(409, "already_done", "This was checked already, or the client sent a newer form. Reload the page.");
      await c.query("UPDATE intake_insurance_checks SET status = $2, done_by = $3, done_at = now() WHERE form_id = $1", [f.id, b.use ? "used" : "set_aside", m.userId]);
      // Older ones (two records merged into one client) are out of date now.
      await c.query("UPDATE intake_insurance_checks k SET status = 'set_aside', done_by = $2, done_at = now() FROM intake_forms f WHERE f.id = k.form_id AND f.client_id = $1 AND k.status = 'waiting'", [clientId, m.userId]);
      if (!b.use) return;
      const v = f.answers;
      if (!v.using) {
        await c.query("UPDATE client_policies SET ended_at = now() WHERE client_id = $1 AND ended_at IS NULL", [clientId]);
        return;
      }
      await c.query("INSERT INTO client_billing (client_id, business_id, details_enc) VALUES ($1,$2,$3) ON CONFLICT (client_id) DO UPDATE SET details_enc = $3, updated_at = now()", [clientId, m.businessId, crypto.encrypt(JSON.stringify(v.person))]);
      const file = await insuranceOnFile(clientId, c);
      for (const [i, p] of v.policies.entries()) {
        let payerId = b.payerIds[i] ?? null;
        if (payerId) {
          if (!(await c.query("SELECT 1 FROM insurance_payers WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [payerId, m.businessId])).rowCount) throw new HttpError(400, "invalid_input", "Choose the insurance company.");
        } else {
          // Its claims address is asked for on the first claim ("Checked for you").
          payerId = (await c.query("INSERT INTO insurance_payers (business_id, name, kind) VALUES ($1,$2,$3) RETURNING id", [m.businessId, p.company, p.claimNumber ? "other" : "group"])).rows[0].id as string;
        }
        const now = file.policies.find((x) => x.rank === i + 1);
        const details = crypto.encrypt(JSON.stringify(policyDetailsOf(p)));
        if (now?.payerId === payerId) await c.query("UPDATE client_policies SET details_enc = $2 WHERE id = $1", [now.id, details]);
        else {
          if (now) await c.query("UPDATE client_policies SET ended_at = now() WHERE id = $1", [now.id]);
          await c.query("INSERT INTO client_policies (business_id, client_id, payer_id, rank, details_enc) VALUES ($1,$2,$3,$4,$5)", [m.businessId, clientId, payerId, i + 1, details]);
        }
      }
      // What the client's record is missing, filled in too.
      await c.query("UPDATE clients SET phone_enc = COALESCE(phone_enc, $2), birthday_enc = COALESCE(birthday_enc, $3) WHERE id = $1", [clientId, v.person.phone ? crypto.encrypt(v.person.phone) : null, crypto.encrypt(v.person.dob.slice(5))]);
    });
    await recordAudit(db, { action: b.use ? "intake.insurance_use" : "intake.insurance_set_aside", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: formId, ip: req.ip });
    return { ok: true };
  });

  app.get<{ Params: { id: string; cardId: string } }>("/api/businesses/:id/intake/cards/:cardId", async (req, reply) => {
    const m = await canTakeForms(req, req.params.id);
    const c = (await db.query<{ form_id: string; client_id: string; file_enc: Buffer }>("SELECT c.form_id, f.client_id, c.file_enc FROM intake_cards c JOIN intake_forms f ON f.id = c.form_id WHERE c.id = $1 AND c.business_id = $2", [clientIdParam(req.params.cardId), m.businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    await requireClient(db, m, c.client_id);
    await recordAudit(db, { action: "intake.card_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: c.form_id, ip: req.ip });
    return reply.type("image/jpeg").send(crypto.openFile(c.file_enc));
  });

  // ---- Settings (owner) ---------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/intake/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (await db.query("SELECT intake_consent_text, intake_training_consent_text, intake_privacy_notice, intake_link_days, intake_link_in_emails, intake_questions, intake_insurance_text FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    return {
      consentText: consentText(b),
      usingDefault: b.intake_consent_text === null,
      defaultConsentText: DEFAULT_CONSENT_TEXT,
      /** What personal training clients agree to (null: no personal training services). */
      trainingConsentText: b.intake_training_consent_text !== null || (await doesTraining(m.businessId)) ? trainingConsentText(b) : null,
      defaultTrainingConsentText: DEFAULT_TRAINING_CONSENT_TEXT,
      privacyNotice: b.intake_privacy_notice,
      linkDays: b.intake_link_days,
      linkInEmails: b.intake_link_in_emails,
      questions: b.intake_questions as CustomQuestion[],
      /** The permission clients sign to have their insurance billed (null: this business doesn't bill insurance). */
      insuranceText: (await billsInsurance(db, m.businessId)) ? (b.intake_insurance_text ?? DEFAULT_INSURANCE_PERMISSION) : null,
      defaultInsuranceText: DEFAULT_INSURANCE_PERMISSION,
      /** Where emailed links point (null: not known yet, so emails go without the link). */
      linkAddress: await publicBase(db, m.businessId, publicUrl),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/intake/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z
      .object({
        consentText: z.string().trim().min(20, "Write the consent wording (at least a sentence).").max(10_000),
        trainingConsentText: z.string().trim().min(20, "Write the personal training consent wording (at least a sentence).").max(10_000).optional(),
        privacyNotice: z.boolean(),
        linkDays: z.number().int().min(1).max(60),
        linkInEmails: z.boolean().optional(),
        /** The owner's own questions; left out: unchanged. */
        questions: z.array(questionSchema).max(40).optional(),
        insuranceText: z.string().trim().min(20, "Write the insurance permission (at least a sentence).").max(10_000).optional(),
      })
      .parse(req.body);
    const questions = b.questions ? cleanCustomQuestions(b.questions as CustomQuestion[]) : null;
    const qProblem = questions ? customQuestionsProblem(questions) : null;
    if (qProblem) throw new HttpError(400, "invalid_input", qProblem);
    const custom = b.consentText === DEFAULT_CONSENT_TEXT ? null : b.consentText;
    await db.query(
      "UPDATE businesses SET intake_consent_text = $2, intake_privacy_notice = $3, intake_link_days = $4, intake_link_in_emails = COALESCE($5, intake_link_in_emails), intake_questions = COALESCE($6::jsonb, intake_questions), intake_insurance_text = CASE WHEN $7::text IS NULL THEN intake_insurance_text ELSE NULLIF($7, $8) END, intake_training_consent_text = CASE WHEN $9::text IS NULL THEN intake_training_consent_text ELSE NULLIF($9, $10) END WHERE id = $1",
      [m.businessId, custom, b.privacyNotice, b.linkDays, b.linkInEmails ?? null, questions ? JSON.stringify(questions) : null, b.insuranceText ?? null, DEFAULT_INSURANCE_PERMISSION, b.trainingConsentText ?? null, DEFAULT_TRAINING_CONSENT_TEXT],
    );
    await recordAudit(db, {
      action: "intake.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip,
      metadata: { customConsent: custom !== null, ...(b.trainingConsentText ? { customTrainingConsent: b.trainingConsentText !== DEFAULT_TRAINING_CONSENT_TEXT } : {}), privacyNotice: b.privacyNotice, linkDays: b.linkDays, linkInEmails: b.linkInEmails ?? null, ...(questions ? { questions: questions.length } : {}) },
    });
    return { ok: true };
  });

  // ---- A client's forms (staff) ----------------------------------------------------
  async function clientSummary(businessId: string, clientId: string) {
    const forms = (
      await db.query<{ id: string; kind: IntakeKind; signed_at: Date; signed_date: string; mode: string; content_enc: string; signature_enc: string }>(
        "SELECT id, kind, signed_at, signed_date, mode, content_enc, signature_enc FROM intake_forms WHERE client_id = $1 AND business_id = $2 ORDER BY signed_at DESC",
        [clientId, businessId],
      )
    ).rows;
    const today = await businessToday(businessId);
    const latest = (k: IntakeKind) => forms.find((f) => f.kind === k) ?? null;
    const hh = latest("health_history");
    const consent = latest("consent");
    const insurance = latest("insurance");
    const insuranceOn = await billsInsurance(db, businessId);
    const insuranceDue = insuranceOn && healthHistoryDue(insurance?.signed_date ?? null, today);
    const training = latest("training");
    const trainingConsent = latest("training_consent");
    const beauty = latest("beauty");
    const cautions = [
      ...new Set([
        ...(hh ? cautionConditions(JSON.parse(crypto.decrypt(hh.content_enc)) as HealthHistory).map((c) => c.label) : []),
        ...(training ? screeningFlags(JSON.parse(crypto.decrypt(training.content_enc)) as TrainingIntake) : []),
        ...(beauty ? beautyFlags(JSON.parse(crypto.decrypt(beauty.content_enc)) as BeautyIntake) : []),
      ]),
    ];
    const kinds = await visitKinds(db, businessId, clientId, today);
    const open = (
      await db.query<{ id: string; kinds: string[]; mode: string; expires_at: Date }>(
        "SELECT id, kinds, mode, expires_at FROM intake_requests WHERE client_id = $1 AND business_id = $2 AND completed_at IS NULL AND expires_at > now() AND mode = 'link' ORDER BY created_at DESC",
        [clientId, businessId],
      )
    ).rows;
    return {
      healthHistory: hh ? { id: hh.id, date: hh.signed_date, due: healthHistoryDue(hh.signed_date, today) } : null,
      /** Only for clients who come for personal training (or signed the form once). */
      training: kinds.training || training ? { id: training?.id ?? null, date: training?.signed_date ?? null, due: kinds.training && healthHistoryDue(training?.signed_date ?? null, today) } : null,
      /** Whether this business does personal training, so the form can be chosen. */
      trainingOn: training !== null || (await doesTraining(businessId)),
      /** Whether clients here are asked for the health history and consent (More, Modules, Intake forms). */
      healthForms: !(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND 'intake' = ANY(menu_off)", [businessId])).rowCount,
      /** They come only for personal training: the massage forms aren't asked for. */
      trainingOnly: kinds.training && !kinds.other && !kinds.beauty,
      /** They come for something the health history and massage consent are for (not only training, beauty or lessons). */
      healthAsked: kinds.other,
      /** Only for clients who come for lashes, brows, waxing or tanning (or signed the form once). */
      beauty: kinds.beauty || beauty ? { id: beauty?.id ?? null, date: beauty?.signed_date ?? null, due: kinds.beauty && healthHistoryDue(beauty?.signed_date ?? null, today) } : null,
      beautyOn: beauty !== null || (await beautyOn(db, businessId)),
      consent: consent ? { id: consent.id, date: consent.signed_date } : null,
      /** Like `training`: only for clients who come for personal training, or signed it once. */
      trainingConsent: kinds.training || trainingConsent ? { id: trainingConsent?.id ?? null, date: trainingConsent?.signed_date ?? null } : null,
      /** Only where insurance is billed (or a form was signed while it was). */
      insurance: insuranceOn || insurance ? { id: insurance?.id ?? null, date: insurance?.signed_date ?? null, due: insuranceDue } : null,
      insuranceOn,
      needed: await formsNeeded(db, businessId, clientId, today),
      cautions,
      forms: forms.map((f) => ({
        id: f.id,
        kind: f.kind,
        date: f.signed_date,
        mode: f.mode,
        signedBy: (JSON.parse(crypto.decrypt(f.signature_enc)) as Signature).name,
      })),
      openLinks: open.map((r) => ({ id: r.id, kinds: r.kinds, expiresAt: r.expires_at.toISOString() })),
    };
  }

  const clientIdParam = (v: string) => {
    const r = z.uuid().safeParse(v);
    if (!r.success) throw new HttpError(404, "not_found");
    return r.data;
  };
  /** The client, if this person may see them (otherwise "not found"). */
  const assertClient = async (m: { businessId: string; userId: string }, clientId: string) => {
    await requireClient(db, m, clientId);
    const businessId = m.businessId;
    const c = (await db.query("SELECT id, email_enc, name_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId, businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    return c as { id: string; email_enc: string | null; name_enc: string };
  };

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/intake", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = clientIdParam(req.params.clientId);
    await assertClient(m, clientId);
    const summary = await clientSummary(m.businessId, clientId);
    // The front desk sees whether forms are signed or needed, not what is in them.
    if (!(await seesFullClient(db, m.businessId, m.userId, clientId))) {
      summary.cautions = [];
      (summary as { limited?: boolean }).limited = true;
    }
    await recordAudit(db, { action: "intake.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { count: summary.forms.length } });
    return summary;
  });

  app.get<{ Params: { id: string; formId: string } }>("/api/businesses/:id/intake/forms/:formId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const formId = clientIdParam(req.params.formId);
    const f = (
      await db.query("SELECT id, client_id, kind, content_enc, signature_enc, signed_at, signed_date, mode FROM intake_forms WHERE id = $1 AND business_id = $2", [formId, m.businessId])
    ).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    // Form answers are clinical: only people who see the client's whole record (never the front desk).
    await requireFullClient(db, m, f.client_id);
    const client = await assertClient(m, f.client_id);
    await recordAudit(db, { action: "intake.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: f.id, ip: req.ip });
    return {
      id: f.id,
      clientId: f.client_id,
      clientName: crypto.decrypt(client.name_enc),
      kind: f.kind,
      date: f.signed_date,
      signedAt: new Date(f.signed_at).toISOString(),
      mode: f.mode,
      content: JSON.parse(crypto.decrypt(f.content_enc)),
      signature: JSON.parse(crypto.decrypt(f.signature_enc)),
      cards: f.kind === "insurance" ? await cardsOf(f.id) : [],
    };
  });

  /**
   * Asks a client for forms: a private link (copied, shown as a QR code, or emailed)
   * or a front-desk session on this device. Returns the token once; only its hash is kept.
   */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/intake/requests", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await canTakeForms(req, req.params.id);
    const clientId = clientIdParam(req.params.clientId);
    const client = await assertClient(m, clientId);
    const b = z
      .object({
        kinds: z.array(kindSchema).min(1).max(INTAKE_KINDS.length),
        mode: z.enum(["link", "in_person"]),
        /** Email the link to the client, to this page address (the one staff are using). */
        emailTo: z.object({ base: z.url().max(300) }).optional(),
      })
      .parse(req.body);
    const kinds = INTAKE_KINDS.filter((k) => b.kinds.includes(k));
    if (kinds.includes("insurance") && !(await billsInsurance(db, m.businessId))) throw new HttpError(400, "invalid_input", "Turn on Insurance billing under Modules first.");
    const biz = (await db.query("SELECT name, display_name, intake_link_days, contact_phone, phone_contact FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const token = randomToken(32);
    // A front-desk session is short; a link lasts the business's chosen number of days.
    const expiresSql = b.mode === "in_person" ? "now() + interval '2 hours'" : "now() + $6 * interval '1 day'";
    const params: unknown[] = [m.businessId, clientId, kinds, sha256(token), b.mode];
    if (b.mode === "link") params.push(biz.intake_link_days);
    const row = (
      await db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO intake_requests (business_id, client_id, kinds, token_hash, mode, expires_at, created_by)
         VALUES ($1,$2,$3,$4,$5,${expiresSql},${b.mode === "link" ? "$7" : "$6"}) RETURNING id, expires_at`,
        [...params, m.userId],
      )
    ).rows[0]!;
    let emailed = false;
    if (b.emailTo) {
      const base = new URL(b.emailTo.base);
      if (!["http:", "https:"].includes(base.protocol)) throw new HttpError(400, "invalid_input", "Use the page's web address.");
      const to = client.email_enc ? crypto.decrypt(client.email_enc) : "";
      if (!to) throw new HttpError(400, "no_email", "This client has no email address. Add one on the client page, or copy the link.");
      const mail = await mailSettings(db, crypto, m.businessId);
      if (!mail) throw new HttpError(400, "no_mailbox", "Set up Email and reminders first, or copy the link.");
      const link = `${base.origin}/intake#${token}`;
      const msg = intakeEmail({ business: biz.display_name || biz.name, clientName: crypto.decrypt(client.name_enc), link, days: biz.intake_link_days, phone: biz.contact_phone, phoneVia: biz.phone_contact });
      const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, status, attempts) VALUES ($1,'intake',$2,'sending',1) RETURNING id", [m.businessId, clientId])).rows[0]!.id;
      try {
        await sendClientMail(mail, to, msg.subject, msg.text, msg.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
        emailed = true;
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'intake link could not be sent' WHERE id = $1", [log]);
        throw new HttpError(502, "email_failed", "The email could not be sent. Copy the link instead, or check Email and reminders.");
      }
    }
    await recordAudit(db, {
      action: "intake.request", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_request", resourceId: row.id, ip: req.ip,
      metadata: { mode: b.mode, kinds: kinds.join(","), emailed },
    });
    return reply.status(201).send({ id: row.id, token, expiresAt: row.expires_at.toISOString(), emailed });
  });

  /** Stops a link from working (for example, sent to the wrong person). */
  app.post<{ Params: { id: string; requestId: string } }>("/api/businesses/:id/intake/requests/:requestId/cancel", async (req) => {
    const m = await canTakeForms(req, req.params.id);
    const id = clientIdParam(req.params.requestId);
    const r = await db.query("UPDATE intake_requests SET expires_at = now() WHERE id = $1 AND business_id = $2 AND completed_at IS NULL RETURNING id", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "intake.request_cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_request", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- The client's page (no sign-in; the token is the key) ------------------------------
  async function openRequest(token: string) {
    const r = (
      await db.query(
        `SELECT r.id, r.business_id, r.client_id, r.kinds, r.mode, b.name, b.display_name, b.brand_color, b.logo, b.logo_mime, b.timezone,
                b.intake_consent_text, b.intake_training_consent_text, b.intake_beauty_consent_text, b.intake_privacy_notice, b.intake_questions, b.intake_insurance_text, b.contact_phone, b.phone_contact,
                (SELECT count(*) FROM memberships ms WHERE ms.business_id = b.id AND ms.role NOT IN ('bookkeeper','accountant','front_desk')) > 1 AS several_providers,
                (SELECT c.share_all_at IS NOT NULL FROM clients c WHERE c.id = r.client_id) AS sharing_answered
           FROM intake_requests r JOIN businesses b ON b.id = r.business_id
          WHERE r.token_hash = $1 AND r.completed_at IS NULL AND r.expires_at > now() AND b.closed_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, "link_not_valid", "This link has expired or was already used. Please ask the business for a new one.");
    return r;
  }
  /** Whether these forms ask about sharing. The training and beauty consents ask only if it was never answered, so signing it can't undo an earlier yes. */
  const asksSharing = (r: { kinds: string[]; several_providers: boolean; sharing_answered: boolean }) =>
    r.several_providers && (r.kinds.includes("consent") || ((r.kinds.includes("training_consent") || r.kinds.includes("beauty")) && !r.sharing_answered));

  app.post("/api/intake/open", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.body);
    const r = await openRequest(token);
    await recordAudit(db, { action: "intake.link_open", outcome: "success", businessId: r.business_id, resourceType: "intake_request", resourceId: r.id, ip: req.ip });
    return {
      business: r.display_name || r.name,
      palette: r.brand_color ? brandPalette(r.brand_color) : null,
      logoDataUrl: r.logo_mime ? `data:${r.logo_mime};base64,${Buffer.from(r.logo).toString("base64")}` : null,
      phone: r.contact_phone ?? "",
      phoneVia: r.phone_contact,
      kinds: r.kinds as IntakeKind[],
      consentText: consentText(r),
      trainingConsentText: trainingConsentText(r),
      beautyConsentText: beautyConsentText(r),
      privacyNotice: r.intake_privacy_notice,
      /** The owner's own questions, at the end of the health history. */
      questions: (r.kinds as IntakeKind[]).includes("health_history") ? (r.intake_questions as CustomQuestion[]) : [],
      /** With more than one provider here, the consent form asks whether they may all see the client's information. */
      askSharing: asksSharing(r),
      insuranceText: (r.kinds as IntakeKind[]).includes("insurance") ? insuranceText(r) : null,
      /** Some of the insurance part is on file: the client can fill it in after typing their date of birth. */
      insuranceOnFile: (r.kinds as IntakeKind[]).includes("insurance") && (await insuranceOnFile(r.client_id)).dobs.length > 0,
      today: utcToZoned(Date.now(), r.timezone).date,
      inPerson: r.mode === "in_person",
      /** The birthday email is on and would go to this client: the form says so under the date of birth. */
      birthdayEmail: await getsBirthdayEmail(db, r.client_id),
    };
  });

  /**
   * What's on file for the insurance part, for the client to check instead of typing it again. The link alone
   * isn't enough: the date of birth has to match, with a few tries per link.
   */
  app.post("/api/intake/prefill", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const b = z.object({ token: z.string().min(20).max(100), dateOfBirth: z.string().max(10) }).parse(req.body);
    const r = await openRequest(b.token);
    if (!(r.kinds as IntakeKind[]).includes("insurance")) throw new HttpError(404, "not_found");
    // Counted before it's compared, so tries sent at the same moment all count.
    const counted = (await db.query("UPDATE intake_requests SET prefill_tries = prefill_tries + 1 WHERE id = $1 AND prefill_tries < $2 RETURNING id", [r.id, PREFILL_TRIES])).rowCount;
    const file = counted ? await insuranceOnFile(r.client_id) : null;
    const ok = !!file && file.dobs.includes(b.dateOfBirth);
    await recordAudit(db, { action: "intake.prefill", outcome: ok ? "success" : "denied", businessId: r.business_id, resourceType: "intake_request", resourceId: r.id, ip: req.ip });
    if (!ok) throw new HttpError(403, "no_match", counted ? "That date doesn't match what we have. Check it, or fill in the form yourself." : "Too many tries. Please fill in the form yourself.");
    return { person: file.person ?? { ...EMPTY_PERSON, dob: b.dateOfBirth }, policies: file.policies.map((p) => ({ company: p.company, ...p.details })) };
  });

  app.post("/api/intake/submit", { bodyLimit: 12 * 1024 * 1024, config: { rateLimit: { max: submitLimit, timeWindow: "1 minute" } } }, async (req) => {
    const body = submitSchema.parse(req.body);
    const r = await openRequest(body.token);
    const today = utcToZoned(Date.now(), r.timezone).date;
    const kinds = r.kinds as IntakeKind[];
    const problems: Record<string, string> = {};
    const hh = body.healthHistory as HealthHistory | undefined;
    if (kinds.includes("health_history")) {
      if (!hh) throw new HttpError(400, "invalid_input", "The health history is missing.");
      Object.assign(problems, prefix("healthHistory", healthHistoryProblems(hh, today)));
      Object.assign(problems, prefix("healthHistory.custom", customAnswerProblems(r.intake_questions as CustomQuestion[], (body.customAnswers ?? {}) as Record<string, CustomAnswer>)));
    }
    const training = body.training as TrainingIntake | undefined;
    if (kinds.includes("training")) {
      if (!training) throw new HttpError(400, "invalid_input", "The personal training form is missing.");
      Object.assign(problems, prefix("training", trainingIntakeProblems(training, today)));
    }
    const beauty = body.beauty as BeautyIntake | undefined;
    if (kinds.includes("beauty")) {
      if (!beauty) throw new HttpError(400, "invalid_input", "The beauty form is missing.");
      Object.assign(problems, prefix("beauty", beautyIntakeProblems(beauty, today)));
    }
    const consents: { consent?: Consent; training_consent?: Consent; beauty?: Consent } = {};
    for (const [kind, sent, text, key] of [["consent", body.consent, consentText(r), "consent"], ["training_consent", body.trainingConsent, trainingConsentText(r), "trainingConsent"], ["beauty", body.beautyConsent, beautyConsentText(r), "beautyConsent"]] as const) {
      if (!kinds.includes(kind)) continue;
      if (!sent) throw new HttpError(400, "invalid_input", "The consent form is missing.");
      const signed: Consent = { text, agreed: sent.agreed, privacyNoticeReceived: r.intake_privacy_notice ? sent.privacyNoticeReceived : false };
      consents[kind] = signed;
      Object.assign(problems, prefix(key, consentProblems(signed)));
      // The notice is asked about once, whichever consents are signed.
      if (r.intake_privacy_notice && !sent.privacyNoticeReceived) problems["consent.privacyNoticeReceived"] = "Check the box to confirm you received the Notice of Privacy Practices.";
    }
    let insurance: InsuranceIntake | null = null;
    let cards: Array<{ policy: number; side: string; bytes: Buffer }> = [];
    if (kinds.includes("insurance")) {
      if (!body.insurance) throw new HttpError(400, "invalid_input", "The insurance part is missing.");
      const { permissionAgreed, cards: sent, ...rest } = body.insurance;
      const answers: InsuranceIntake = { ...rest, permission: { text: insuranceText(r), agreed: permissionAgreed } };
      Object.assign(problems, prefix("insurance", insuranceIntakeProblems(answers, today)));
      insurance = cleanInsuranceIntake(answers);
      cards = sent
        .filter((c) => c.policy < insurance!.policies.length)
        .map((c) => {
          const jpeg = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(c.image);
          const bytes = jpeg ? Buffer.from(jpeg[1]!, "base64") : null;
          if (!bytes || !jpegSize(bytes)) throw new HttpError(400, "invalid_input", "A photo of the card couldn't be read. Try another photo, or leave it out.");
          return { policy: c.policy, side: c.side, bytes };
        });
    }
    const drawn = body.signature.method === "drawn";
    const signature: Signature = {
      name: body.signature.name.trim(), signer: body.signature.signer, relationship: body.signature.signer === "guardian" ? body.signature.relationship.trim() : "",
      ...(drawn ? { method: "drawn" as const, drawing: body.signature.drawing ?? "" } : {}),
    };
    Object.assign(problems, prefix("signature", signatureProblems(signature)));
    if (Object.keys(problems).length) throw new FormProblems(problems);

    const client = await db.connect();
    const ids: string[] = [];
    let birthdaySet = false;
    try {
      await client.query("BEGIN");
      // Claim the request first, so the same link can never be submitted twice.
      const claimed = await client.query("UPDATE intake_requests SET completed_at = now() WHERE id = $1 AND completed_at IS NULL RETURNING id", [r.id]);
      if (!claimed.rowCount) throw new HttpError(409, "already_submitted", "These forms were already sent. Thank you.");
      const sig = crypto.encrypt(JSON.stringify(signature));
      const share = (body.consent ?? body.trainingConsent ?? body.beautyConsent)?.shareWithPractice === true;
      const sharingAsked = asksSharing(r);
      const sharingOn = (["consent", "training_consent", "beauty"] as const).find((k) => kinds.includes(k));
      for (const kind of kinds) {
        const qs = r.intake_questions as CustomQuestion[];
        const content =
          kind === "health_history"
            ? { ...cleanHealthHistory(hh!), ...(qs.length ? { custom: customAnswerRecords(qs, (body.customAnswers ?? {}) as Record<string, CustomAnswer>) } : {}) }
            : kind === "training"
              ? cleanTrainingIntake(training!)
              : kind === "beauty"
                ? { ...cleanBeautyIntake(beauty!), consent: consents.beauty! }
              : kind === "consent" || kind === "training_consent"
                ? consents[kind]!
                : insurance!;
        const row = await client.query<{ id: string }>(
          "INSERT INTO intake_forms (business_id, client_id, kind, content_enc, signature_enc, signed_date, request_id, mode, share_with_practice) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
          [r.business_id, r.client_id, kind, crypto.encrypt(JSON.stringify(content)), sig, today, r.id, r.mode, kind === sharingOn && sharingAsked ? share : null],
        );
        ids.push(row.rows[0]!.id);
        if (kind === "insurance") {
          const formId = row.rows[0]!.id;
          // An older form still waiting is replaced by this one. The same as on file: nothing for staff to compare.
          await client.query("UPDATE intake_insurance_checks k SET status = 'set_aside', done_at = now() FROM intake_forms f WHERE f.id = k.form_id AND f.client_id = $1 AND k.status = 'waiting'", [r.client_id]);
          const same = sameInsurance(insurance!, await insuranceOnFile(r.client_id, client));
          await client.query("INSERT INTO intake_insurance_checks (form_id, business_id, status) VALUES ($1,$2,$3)", [formId, r.business_id, same ? "nothing" : "waiting"]);
          for (const c of cards) await client.query("INSERT INTO intake_cards (business_id, form_id, policy, side, file_enc) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [r.business_id, formId, c.policy, c.side, crypto.sealFile(c.bytes)]);
        }
      }
      // Their birthday, for the birthday email (owner, 2026-12-22): what the client typed is used, even if the page had another.
      const dob = hh?.dateOfBirth || training?.dateOfBirth || insurance?.person.dob;
      if (dob) birthdaySet = await birthdayFromForm(client, crypto, r.client_id, dob);
      if (beauty && kinds.includes("beauty")) await patchTestFromForm(client, crypto, r.client_id, cleanBeautyIntake(beauty));
      // The client's own signed answer decides whether every provider here may see their information.
      if (sharingAsked) {
        await client.query("UPDATE clients SET share_all = $2, share_all_source = 'consent_form', share_all_at = now(), share_all_by = NULL WHERE id = $1", [r.client_id, share]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    for (const id of ids) {
      await recordAudit(db, { action: "intake.submit", outcome: "success", businessId: r.business_id, resourceType: "intake_form", resourceId: id, ip: req.ip, metadata: { mode: r.mode, signature: drawn ? "drawn" : "typed" } });
    }
    if (birthdaySet) await recordAudit(db, { action: "client.update", outcome: "success", businessId: r.business_id, resourceType: "client", resourceId: r.client_id, ip: req.ip, metadata: { fields: "birthday", from: "intake_form" } });
    return { ok: true, inPerson: r.mode === "in_person" };
  });
}

function prefix(p: string, o: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [`${p}.${k}`, v]));
}

/** Trims answers and keeps only known conditions, in list order. */
function cleanHealthHistory(h: HealthHistory): HealthHistory {
  const t = (s: string) => s.trim();
  return {
    dateOfBirth: h.dateOfBirth,
    emergencyName: t(h.emergencyName),
    emergencyPhone: t(h.emergencyPhone),
    reason: t(h.reason),
    painAreas: t(h.painAreas),
    pressure: h.pressure,
    hadMassageBefore: h.hadMassageBefore,
    conditions: CONDITIONS.map((c) => c.id).filter((id) => h.conditions.includes(id)),
    conditionDetails: t(h.conditionDetails),
    medications: t(h.medications),
    allergies: t(h.allergies),
    physicianCare: t(h.physicianCare),
    other: t(h.other),
    ...(h.painMarks?.length ? { painMarks: h.painMarks.map((m) => ({ region: m.region, kind: m.kind, ...(m.x !== undefined && m.y !== undefined ? { x: Math.round(m.x * 10) / 10, y: Math.round(m.y * 10) / 10 } : {}) })) } : {}),
  };
}

/** The email with the link. General wording: no health details. */
export function intakeEmail(v: { business: string; clientName: string; link: string; days: number; phone?: string | null; phoneVia?: string | null }) {
  const first = v.clientName.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const subject = `Forms to fill in before your visit with ${v.business}`;
  const contact = v.phone ? ` If you have questions, ${reachBy(v.phoneVia, v.phone)}.` : "";
  const text = `Hi ${first},\n\nPlease fill in your forms before your visit with ${v.business}. It takes about 5 minutes:\n\n${v.link}\n\nThe link works for ${v.days} ${v.days === 1 ? "day" : "days"} and only once.${contact}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>Please fill in your forms before your visit with <strong>${esc(v.business)}</strong>. It takes about 5 minutes:</p><p><a href="${esc(v.link)}">Fill in my forms</a></p><p>The link works for ${v.days} ${v.days === 1 ? "day" : "days"} and only once.${esc(contact)}</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}
