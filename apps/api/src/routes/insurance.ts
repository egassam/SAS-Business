import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  EMPTY_PERSON, MAX_DIAGNOSES, PAYER_KIND_IDS, claimOpenCents, claimProblems, claimStatusFrom, claimTotal, cleanCode, fromDay, isProcedureCode, occurrenceDays, toDay, utcToZoned,
  type ClaimAnswer, type ClaimDetails, type ClaimPerson, type ClaimStatus, type FullClaim, type PayerKind, type PolicyDetails, type SoapContent,
} from "@sas/core";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { claimFormPdf, claimSummaryPdf } from "../claim-pdf.js";
import { claimStart, insertClaim, noteServices } from "../claim-start.js";
import { fullSql, requireFullClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { syncClaimAnswer } from "../ledger.js";
import { inTransaction, toSchedule, type AppointmentRow } from "./scheduling.js";

type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

const text = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters.`);
const optionalDay = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose the date.").refine((d) => !d || !Number.isNaN(Date.parse(d)), "Choose the date.");
const realDay = optionalDay.refine((d) => d !== "", "Choose the date.");
const state = z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, "Use the state's 2 letters.");
const zip = z.string().trim().regex(/^(\d{5}(-?\d{4})?)?$/, "A ZIP code is 5 or 9 digits.");
const npi = z.string().trim().regex(/^(\d{10})?$/, "An NPI is 10 digits.");
const cents = z.number().int().min(0).max(9_999_999);

const personBody = z.object({
  lastName: text(40), firstName: text(40), middle: text(20), dob: optionalDay, sex: z.enum(["M", "F", ""]), address: text(80), city: text(40), state, zip, phone: text(30),
});
const payerBody = z.object({ name: text(80).min(1, "Add the insurance company's name."), kind: z.enum(PAYER_KIND_IDS), address: text(80), city: text(40), state, zip, phone: text(30) });
const modifiers = z.array(z.string().transform(cleanCode).pipe(z.string().regex(/^[A-Z0-9]{2}$/, "Modifiers are 2 letters or digits."))).max(4, "Up to 4 modifiers.");
const codeBody = z.object({
  code: z.string().transform(cleanCode).refine(isProcedureCode, "A procedure code is 5 letters or digits."), modifiers, label: text(120), chargeCents: cents, units: z.number().int().min(1).max(99), serviceId: z.uuid().nullable(),
});
const policyBody = z.object({
  payerId: z.uuid(), rank: z.union([z.literal(1), z.literal(2)]),
  details: z.object({ memberId: text(40), group: text(40), planName: text(60), relationship: z.enum(["self", "spouse", "child", "other"]), insured: personBody, claimNumber: text(40) }),
});
// Loose on purpose: a claim can be saved half done, and claimProblems says what's missing.
const claimBody = z.object({
  diagnoses: z.array(z.string().max(12).transform(cleanCode)).max(MAX_DIAGNOSES),
  lines: z
    .array(
      z.object({
        date: optionalDay, place: z.string().trim().max(2), code: z.string().max(10).transform(cleanCode), modifiers: z.array(z.string().max(4).transform(cleanCode)).max(4), pointers: z.string().regex(/^[A-L]{0,12}$/),
        chargeCents: cents, units: z.number().int().min(0).max(999), providerId: z.uuid().or(z.literal("")),
      }),
    )
    .max(50, "A claim holds up to 50 services."),
  work: z.boolean(), auto: z.boolean(), autoState: state, otherAccident: z.boolean(), onsetDate: optionalDay, referringName: text(60), referringNpi: npi, authNumber: text(40),
  acceptAssignment: z.boolean(), signatureOnFile: z.boolean(), resubmission: z.enum(["", "7", "8"]), originalRef: text(30), clientPaidCents: cents,
});
const answerBody = z.object({ date: realDay, paidCents: z.number().int().min(-9_999_999).max(9_999_999), adjustmentCents: z.number().int().min(-9_999_999).max(9_999_999), clientCents: z.number().int().min(-9_999_999).max(9_999_999), denied: z.boolean(), method: z.enum(["check", "bank"]), note: text(300) });

interface ClaimRow {
  id: string; client_id: string; policy_id: string; number: number; status: ClaimStatus; details_enc: string; sent_enc: string | null; sent_on: string | null; sent_at: Date | null;
  total_cents: number; prior_paid_cents: number; first_claim_id: string | null;
}

/**
 * Insurance billing (the build list, 2026-12-22): paper CMS-1500 claims, checked before they're sent, with what the
 * insurer answers. A claim holds diagnoses, so it's for the client's own providers (or someone the client shares with),
 * never the front desk or the bookkeeper; the books get only the amount and the date.
 */
export function registerInsurance(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const base = "/api/businesses/:id/insurance";
  type P = { Params: { id: string } };
  const lock = (v: unknown) => crypto.encrypt(JSON.stringify(v));
  const open = <T>(v: string) => JSON.parse(crypto.decrypt(v)) as T;

  async function member(req: FastifyRequest<P>) {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const b = (await db.query<{ hipaa: boolean; timezone: string }>("SELECT hipaa, timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    if (!b.hipaa) throw new HttpError(409, "not_health", "Insurance billing is for health businesses.");
    return { ...m, today: utcToZoned(Date.now(), b.timezone).date };
  }
  type M = Awaited<ReturnType<typeof member>>;
  const audit = (req: FastifyRequest, m: M, action: string, resourceType: string, resourceId: string | null, metadata: Record<string, string | number | boolean> = {}) =>
    recordAudit(db, { action: `insurance.${action}`, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType, ...(resourceId ? { resourceId } : {}), ip: req.ip, metadata });
  const idOf = (v: string) => {
    const r = z.uuid().safeParse(v);
    if (!r.success) throw new HttpError(404, "not_found");
    return r.data;
  };

  async function claimRow(q: Q, m: M, id: string, forUpdate = false): Promise<ClaimRow> {
    const r = (await q.query(`SELECT * FROM claims WHERE id = $1 AND business_id = $2${forUpdate ? " FOR UPDATE" : ""}`, [idOf(id), m.businessId])).rows[0] as ClaimRow | undefined;
    if (!r) throw new HttpError(404, "not_found");
    await requireFullClient(q, m, r.client_id);
    return r;
  }
  const answersOf = async (q: Q, claimId: string) =>
    (await q.query("SELECT * FROM claim_answers WHERE claim_id = $1 AND removed_at IS NULL ORDER BY answer_date, created_at", [claimId])).rows as Array<{
      id: string; answer_date: string; paid_cents: number; adjustment_cents: number; client_cents: number; method: "check" | "bank"; denied: boolean; note_enc: string | null; created_at: Date;
    }>;
  const plainAnswer = (a: Awaited<ReturnType<typeof answersOf>>[number]): ClaimAnswer => ({ paidCents: a.paid_cents, adjustmentCents: a.adjustment_cents, clientCents: a.client_cents, denied: a.denied });

  async function patientOf(q: Q, clientId: string): Promise<{ person: ClaimPerson; saved: boolean }> {
    const r = (await q.query("SELECT c.name_enc, c.birthday_enc, c.phone_enc, b.details_enc FROM clients c LEFT JOIN client_billing b ON b.client_id = c.id WHERE c.id = $1", [clientId])).rows[0];
    if (r.details_enc) return { person: open<ClaimPerson>(r.details_enc), saved: true };
    // A start from what the client's record has; the practice checks it against the insurance card.
    const names = crypto.decrypt(r.name_enc).trim().split(/\s+/);
    const dob = r.birthday_enc ? crypto.decrypt(r.birthday_enc) : "";
    return {
      person: { ...EMPTY_PERSON, lastName: names.length > 1 ? names[names.length - 1]! : "", firstName: names.length > 1 ? names.slice(0, -1).join(" ") : names[0] ?? "", dob: /^\d{4}-\d{2}-\d{2}$/.test(dob) ? dob : "", phone: r.phone_enc ? crypto.decrypt(r.phone_enc) : "" },
      saved: false,
    };
  }

  /** Everything on the claim: as it was sent, or as it would be now. */
  async function fullClaim(q: Q, m: M, c: ClaimRow): Promise<FullClaim> {
    if (c.status !== "draft" && c.sent_enc) return open<FullClaim>(c.sent_enc);
    const p = (await q.query("SELECT p.rank, p.details_enc, y.name, y.kind, y.address, y.city, y.state, y.zip FROM client_policies p JOIN insurance_payers y ON y.id = p.payer_id WHERE p.id = $1", [c.policy_id])).rows[0];
    const o = (
      await q.query("SELECT p.details_enc, y.name FROM client_policies p JOIN insurance_payers y ON y.id = p.payer_id WHERE p.client_id = $1 AND p.rank <> $2 AND p.ended_at IS NULL ORDER BY p.created_at LIMIT 1", [c.client_id, p.rank])
    ).rows[0];
    const b = (await q.query("SELECT name, contact_phone, statement_tax_id_enc, statement_npi, invoice_from_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const details = open<ClaimDetails>(c.details_enc);
    const people = (await q.query("SELECT u.id, u.name_enc, m.provider_npi FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND u.id = ANY($2::uuid[])", [m.businessId, details.lines.map((l) => l.providerId).filter(Boolean)])).rows;
    return {
      number: String(c.number),
      payer: { name: p.name, kind: p.kind as PayerKind, address: p.address, city: p.city, state: p.state, zip: p.zip },
      patient: (await patientOf(q, c.client_id)).person,
      policy: open<PolicyDetails>(p.details_enc),
      other: o ? { name: o.name, policy: open<PolicyDetails>(o.details_enc) } : null,
      claim: details,
      practice: {
        name: b.name, address: b.invoice_from_enc ? crypto.decrypt(b.invoice_from_enc) : "", phone: b.contact_phone ?? "", taxId: b.statement_tax_id_enc ? crypto.decrypt(b.statement_tax_id_enc) : "", npi: b.statement_npi ?? "",
        providers: Object.fromEntries(people.map((x) => [x.id, { name: crypto.decrypt(x.name_enc), npi: x.provider_npi ?? "" }])),
      },
      paidCents: c.prior_paid_cents + details.clientPaidCents,
      date: m.today,
    };
  }

  async function newClaim(c: PoolClient, m: M, v: { clientId: string; policyId: string; details: ClaimDetails; priorPaid?: number; firstId?: string }): Promise<string> {
    return (await insertClaim(c, crypto, { businessId: m.businessId, userId: m.userId, ...v })).id;
  }

  async function checkProviders(m: M, d: ClaimDetails) {
    const ids = [...new Set(d.lines.map((l) => l.providerId).filter(Boolean))];
    const n = (await db.query("SELECT count(*)::int AS n FROM memberships WHERE business_id = $1 AND user_id = ANY($2::uuid[])", [m.businessId, ids])).rows[0].n;
    if (n !== ids.length) throw new HttpError(400, "invalid_input", "Choose who did each service.");
  }

  // ---- The list, the insurance companies and the practice's codes ------------------------------

  app.get<P>(base, async (req) => {
    const m = await member(req);
    const claims = (
      await db.query(
        `SELECT k.id, k.number, k.status, k.sent_on, k.total_cents, k.first_claim_id, k.client_id, c.name_enc, y.name AS payer,
                COALESCE((SELECT SUM(a.paid_cents) FROM claim_answers a WHERE a.claim_id = k.id AND a.removed_at IS NULL), 0)::int AS paid,
                (SELECT count(*)::int FROM claim_answers a WHERE a.claim_id = k.id AND a.removed_at IS NULL) AS answers
           FROM claims k JOIN clients c ON c.id = k.client_id JOIN client_policies p ON p.id = k.policy_id JOIN insurance_payers y ON y.id = p.payer_id
          WHERE k.business_id = $1 AND ${fullSql("c", 2)} ORDER BY k.number DESC LIMIT 500`,
        [m.businessId, m.userId],
      )
    ).rows;
    const payers = (await db.query("SELECT id, name, kind, address, city, state, zip, phone FROM insurance_payers WHERE business_id = $1 AND archived_at IS NULL ORDER BY lower(name)", [m.businessId])).rows;
    const codes = (await db.query('SELECT id, code, modifiers, label, charge_cents AS "chargeCents", units, service_id AS "serviceId" FROM procedure_codes WHERE business_id = $1 ORDER BY code, created_at', [m.businessId])).rows;
    const services = (await db.query("SELECT id, name FROM services WHERE business_id = $1 ORDER BY lower(name)", [m.businessId])).rows;
    const b = (await db.query("SELECT claim_print_x AS x, claim_print_y AS y FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    await audit(req, m, "claims_view", "claim", null, { claims: claims.length });
    return {
      today: m.today, payers, codes, services, print: b,
      claims: claims.map((k) => ({
        id: k.id, number: k.number, status: k.status, sentOn: k.sent_on, totalCents: k.total_cents, paidCents: k.paid, second: !!k.first_claim_id, clientId: k.client_id, clientName: crypto.decrypt(k.name_enc), payer: k.payer,
        // Days since it was sent with no answer at all.
        waitingDays: k.status === "sent" && !k.answers ? Math.round((Date.parse(m.today) - Date.parse(k.sent_on)) / 86_400_000) : null,
      })),
    };
  });

  app.put<P>(`${base}/print`, async (req) => {
    const m = await member(req);
    const b = z.object({ x: z.number().int().min(-100).max(100), y: z.number().int().min(-100).max(100) }).parse(req.body);
    await db.query("UPDATE businesses SET claim_print_x = $2, claim_print_y = $3 WHERE id = $1", [m.businessId, b.x, b.y]);
    await audit(req, m, "print_update", "business", m.businessId);
    return { ok: true };
  });

  app.post<P>(`${base}/payers`, async (req, reply) => {
    const m = await member(req);
    const b = payerBody.parse(req.body);
    const id = (await db.query("INSERT INTO insurance_payers (business_id, name, kind, address, city, state, zip, phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [m.businessId, b.name, b.kind, b.address, b.city, b.state, b.zip, b.phone])).rows[0].id;
    await audit(req, m, "payer_add", "insurance_payer", id);
    return reply.status(201).send({ id });
  });
  app.put<{ Params: { id: string; payerId: string } }>(`${base}/payers/:payerId`, async (req) => {
    const m = await member(req);
    const b = payerBody.parse(req.body);
    const r = await db.query("UPDATE insurance_payers SET name=$3, kind=$4, address=$5, city=$6, state=$7, zip=$8, phone=$9 WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [idOf(req.params.payerId), m.businessId, b.name, b.kind, b.address, b.city, b.state, b.zip, b.phone]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "payer_update", "insurance_payer", req.params.payerId);
    return { ok: true };
  });
  app.delete<{ Params: { id: string; payerId: string } }>(`${base}/payers/:payerId`, async (req) => {
    const m = await member(req);
    // Not a count or a name: some of the clients may be another provider's.
    if ((await db.query("SELECT 1 FROM client_policies WHERE payer_id = $1 AND ended_at IS NULL", [idOf(req.params.payerId)])).rowCount) throw new HttpError(409, "in_use", "A client still has this insurance. End it on the client's insurance page first.");
    const r = await db.query("UPDATE insurance_payers SET archived_at = now() WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [req.params.payerId, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "payer_remove", "insurance_payer", req.params.payerId);
    return { ok: true };
  });

  const codeValues = async (m: M, body: unknown) => {
    const b = codeBody.parse(body);
    if (b.serviceId && !(await db.query("SELECT 1 FROM services WHERE id = $1 AND business_id = $2", [b.serviceId, m.businessId])).rowCount) throw new HttpError(400, "invalid_input", "Choose one of your services.");
    return [b.code, b.modifiers, b.label, b.chargeCents, b.units, b.serviceId];
  };
  app.post<P>(`${base}/codes`, async (req, reply) => {
    const m = await member(req);
    const id = (await db.query("INSERT INTO procedure_codes (business_id, code, modifiers, label, charge_cents, units, service_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [m.businessId, ...(await codeValues(m, req.body))])).rows[0].id;
    await audit(req, m, "code_add", "procedure_code", id);
    return reply.status(201).send({ id });
  });
  app.put<{ Params: { id: string; codeId: string } }>(`${base}/codes/:codeId`, async (req) => {
    const m = await member(req);
    const r = await db.query("UPDATE procedure_codes SET code=$3, modifiers=$4, label=$5, charge_cents=$6, units=$7, service_id=$8 WHERE id = $1 AND business_id = $2", [idOf(req.params.codeId), m.businessId, ...(await codeValues(m, req.body))]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "code_update", "procedure_code", req.params.codeId);
    return { ok: true };
  });
  app.delete<{ Params: { id: string; codeId: string } }>(`${base}/codes/:codeId`, async (req) => {
    const m = await member(req);
    const r = await db.query("DELETE FROM procedure_codes WHERE id = $1 AND business_id = $2", [idOf(req.params.codeId), m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "code_remove", "procedure_code", req.params.codeId);
    return { ok: true };
  });

  // ---- A client's insurance --------------------------------------------------------------------

  app.get<{ Params: { id: string; clientId: string } }>(`${base}/clients/:clientId`, async (req) => {
    const m = await member(req);
    const clientId = req.params.clientId;
    await requireFullClient(db, m, clientId);
    const name = crypto.decrypt((await db.query("SELECT name_enc FROM clients WHERE id = $1", [clientId])).rows[0].name_enc);
    const patient = await patientOf(db, clientId);
    const policies = (
      await db.query("SELECT p.id, p.payer_id, p.rank, p.details_enc, y.name FROM client_policies p JOIN insurance_payers y ON y.id = p.payer_id WHERE p.client_id = $1 AND p.ended_at IS NULL ORDER BY p.rank, p.created_at", [clientId])
    ).rows.map((p) => ({ id: p.id, payerId: p.payer_id, payer: p.name, rank: p.rank, details: open<PolicyDetails>(p.details_enc) }));
    const claims = (await db.query("SELECT id, number, status, details_enc, sent_on, total_cents FROM claims WHERE client_id = $1 ORDER BY number DESC", [clientId])).rows;
    const billed = new Set(claims.flatMap((k) => open<ClaimDetails>(k.details_enc).lines.map((l) => l.date)));
    // The client's visits of the last year, to fill in a claim from.
    const from = fromDay(toDay(m.today) - 365);
    const rows = (
      await db.query<AppointmentRow & { service_name: string | null }>(
        `SELECT a.id, a.staff_user_id, a.client_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, s.name AS service_name
           FROM appointments a LEFT JOIN services s ON s.id = a.service_id
          WHERE a.business_id = $1 AND a.client_id = $2 AND a.cancelled_at IS NULL AND a.start_date <= $3 AND ${mayOccurOnOrAfter("a", 4)}`,
        [m.businessId, clientId, m.today, from],
      )
    ).rows;
    const missed = new Set((await db.query("SELECT appointment_id, visit_date FROM visit_outcomes WHERE client_id = $1", [clientId])).rows.map((r) => `${r.appointment_id}:${r.visit_date}`));
    const visits = rows
      .flatMap((r) => occurrenceDays(toSchedule(r), toDay(from), toDay(m.today) + 1).map((d) => ({ key: `${r.id}:${fromDay(d)}`, date: fromDay(d), service: r.service_name ?? "Visit", serviceId: r.service_id, providerId: r.staff_user_id, billed: billed.has(fromDay(d)) })))
      .filter((v) => !missed.has(v.key))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 60);
    // What the provider picked for the claim in each visit's signed note.
    const noted = new Map<string, { diagnoses: string[]; services: Awaited<ReturnType<typeof noteServices>> }>();
    for (const n of (await db.query("SELECT appointment_id, visit_date, content_enc FROM soap_notes WHERE business_id = $1 AND client_id = $2 AND signed_at IS NOT NULL AND appointment_id IS NOT NULL AND visit_date >= $3", [m.businessId, clientId, from])).rows) {
      const content = open<SoapContent>(n.content_enc);
      if (content.billing) noted.set(`${n.appointment_id}:${n.visit_date}`, { diagnoses: content.billing.diagnoses, services: await noteServices(db, m.businessId, content) });
    }
    const providers = (
      await db.query("SELECT u.id, u.name_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk') ORDER BY m.created_at", [m.businessId])
    ).rows.map((p) => ({ id: p.id, name: crypto.decrypt(p.name_enc) }));
    await audit(req, m, "client_view", "client", clientId);
    return {
      name, patient: patient.person, patientSaved: patient.saved, policies, visits: visits.map((v) => ({ ...v, note: noted.get(v.key) ?? null })), providers,
      claims: claims.map((k) => ({ id: k.id, number: k.number, status: k.status, sentOn: k.sent_on, totalCents: k.total_cents })),
      // The next claim starts with the last one's diagnoses and answers, and what the client's form says.
      hasLast: claims.length > 0,
      start: await claimStart(db, crypto, clientId),
    };
  });

  app.put<{ Params: { id: string; clientId: string } }>(`${base}/clients/:clientId/billing`, async (req) => {
    const m = await member(req);
    await requireFullClient(db, m, req.params.clientId);
    const b = personBody.parse(req.body);
    await db.query("INSERT INTO client_billing (client_id, business_id, details_enc) VALUES ($1,$2,$3) ON CONFLICT (client_id) DO UPDATE SET details_enc = $3, updated_at = now()", [req.params.clientId, m.businessId, lock(b)]);
    await audit(req, m, "client_update", "client", req.params.clientId);
    return { ok: true };
  });

  async function checkPolicy(m: M, clientId: string, b: z.infer<typeof policyBody>, except: string | null) {
    if (!(await db.query("SELECT 1 FROM insurance_payers WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [b.payerId, m.businessId])).rowCount) throw new HttpError(400, "invalid_input", "Choose the insurance company.");
    if ((await db.query("SELECT 1 FROM client_policies WHERE client_id = $1 AND rank = $2 AND ended_at IS NULL AND id IS DISTINCT FROM $3", [clientId, b.rank, except])).rowCount)
      throw new HttpError(409, "rank_taken", b.rank === 1 ? "This client already has insurance that pays first. Change it, or end it." : "This client already has insurance that pays second. Change it, or end it.");
  }
  app.post<{ Params: { id: string; clientId: string } }>(`${base}/clients/:clientId/policies`, async (req, reply) => {
    const m = await member(req);
    await requireFullClient(db, m, req.params.clientId);
    const b = policyBody.parse(req.body);
    await checkPolicy(m, req.params.clientId, b, null);
    const id = (await db.query("INSERT INTO client_policies (business_id, client_id, payer_id, rank, details_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id", [m.businessId, req.params.clientId, b.payerId, b.rank, lock(b.details)])).rows[0].id;
    await audit(req, m, "policy_add", "client_policy", id);
    return reply.status(201).send({ id });
  });
  async function policyClient(m: M, id: string): Promise<string> {
    const r = (await db.query("SELECT client_id FROM client_policies WHERE id = $1 AND business_id = $2 AND ended_at IS NULL", [idOf(id), m.businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    await requireFullClient(db, m, r.client_id);
    return r.client_id;
  }
  app.put<{ Params: { id: string; policyId: string } }>(`${base}/policies/:policyId`, async (req) => {
    const m = await member(req);
    const clientId = await policyClient(m, req.params.policyId);
    const b = policyBody.parse(req.body);
    await checkPolicy(m, clientId, b, req.params.policyId);
    await db.query("UPDATE client_policies SET payer_id = $2, rank = $3, details_enc = $4 WHERE id = $1", [req.params.policyId, b.payerId, b.rank, lock(b.details)]);
    await audit(req, m, "policy_update", "client_policy", req.params.policyId);
    return { ok: true };
  });
  app.delete<{ Params: { id: string; policyId: string } }>(`${base}/policies/:policyId`, async (req) => {
    const m = await member(req);
    await policyClient(m, req.params.policyId);
    await db.query("UPDATE client_policies SET ended_at = now() WHERE id = $1", [req.params.policyId]);
    await audit(req, m, "policy_end", "client_policy", req.params.policyId);
    return { ok: true };
  });

  // ---- Claims ----------------------------------------------------------------------------------

  app.post<P>(`${base}/claims`, async (req, reply) => {
    const m = await member(req);
    const b = z.object({ policyId: z.uuid(), details: claimBody }).parse(req.body);
    const clientId = await policyClient(m, b.policyId);
    await checkProviders(m, b.details);
    const id = await inTransaction(db, (c) => newClaim(c, m, { clientId, policyId: b.policyId, details: b.details }));
    await audit(req, m, "claim_create", "claim", id);
    return reply.status(201).send({ id });
  });

  type C = { Params: { id: string; claimId: string } };
  app.get<C>(`${base}/claims/:claimId`, async (req) => {
    const m = await member(req);
    const c = await claimRow(db, m, req.params.claimId);
    const f = await fullClaim(db, m, c);
    const answers = await answersOf(db, c.id);
    const linked = (await db.query("SELECT id, number FROM claims WHERE id = $1 OR first_claim_id = $2", [c.first_claim_id, c.id])).rows;
    const name = crypto.decrypt((await db.query("SELECT name_enc FROM clients WHERE id = $1", [c.client_id])).rows[0].name_enc);
    await audit(req, m, "claim_view", "claim", c.id);
    return {
      id: c.id, number: c.number, status: c.status, sentOn: c.sent_on, today: m.today, clientId: c.client_id, clientName: name, policyId: c.policy_id, payer: f.payer.name, details: f.claim, totalCents: c.total_cents, priorPaidCents: c.prior_paid_cents,
      problems: c.status === "draft" ? claimProblems(f, m.today) : [],
      openCents: claimOpenCents(c.total_cents - c.prior_paid_cents, answers.map(plainAnswer)),
      firstClaim: linked.find((l) => l.id === c.first_claim_id) ?? null,
      secondClaim: linked.find((l) => l.id !== c.first_claim_id) ?? null,
      answers: answers.map((a) => ({ id: a.id, date: a.answer_date, ...plainAnswer(a), method: a.method, note: a.note_enc ? crypto.decrypt(a.note_enc) : "" })),
    };
  });

  app.put<C>(`${base}/claims/:claimId`, async (req) => {
    const m = await member(req);
    const details = claimBody.parse(req.body);
    await checkProviders(m, details);
    await inTransaction(db, async (q) => {
      const c = await claimRow(q, m, req.params.claimId, true);
      if (c.status !== "draft") throw new HttpError(409, "already_sent", "This claim was sent. Choose Correct it to change it.");
      await q.query("UPDATE claims SET details_enc = $2, total_cents = $3, updated_at = now() WHERE id = $1", [c.id, lock(details), claimTotal(details)]);
    });
    await audit(req, m, "claim_update", "claim", req.params.claimId);
    return { ok: true };
  });

  app.delete<C>(`${base}/claims/:claimId`, async (req) => {
    const m = await member(req);
    await inTransaction(db, async (q) => {
      const c = await claimRow(q, m, req.params.claimId, true);
      // Once it has been sent it's a record: it can be corrected or closed, not deleted.
      if (c.status !== "draft" || c.sent_at) throw new HttpError(409, "already_sent", "This claim was sent, so it's kept. You can close it instead.");
      await q.query("DELETE FROM claims WHERE id = $1", [c.id]);
    });
    await audit(req, m, "claim_delete", "claim", req.params.claimId);
    return { ok: true };
  });

  app.post<C>(`${base}/claims/:claimId/send`, async (req) => {
    const m = await member(req);
    await inTransaction(db, async (q) => {
      const c = await claimRow(q, m, req.params.claimId, true);
      if (c.status !== "draft") throw new HttpError(409, "already_sent", "This claim is already marked as sent.");
      const f = await fullClaim(q, m, c);
      if (claimProblems(f, m.today).some((p) => p.kind === "fix")) throw new HttpError(409, "not_ready", "Fix what's listed first.");
      await q.query("UPDATE claims SET status = 'sent', sent_enc = $2, sent_on = $3, sent_at = now(), updated_at = now() WHERE id = $1", [c.id, lock(f), m.today]);
    });
    await audit(req, m, "claim_send", "claim", req.params.claimId);
    return { ok: true };
  });

  /** Correct a sent or denied claim, or close one for good (and open it again). */
  app.post<C>(`${base}/claims/:claimId/status`, async (req) => {
    const m = await member(req);
    const { to } = z.object({ to: z.enum(["draft", "closed", "open"]) }).parse(req.body);
    await inTransaction(db, async (q) => {
      const c = await claimRow(q, m, req.params.claimId, true);
      const ok = to === "open" ? c.status === "closed" : to === "draft" ? c.status !== "draft" && c.status !== "closed" : c.status !== "draft" && c.status !== "closed";
      if (!ok) throw new HttpError(409, "wrong_status", "This claim changed. Reload it and try again.");
      if (to === "open") return void (await setStatus(q, c));
      await q.query("UPDATE claims SET status = $2, updated_at = now() WHERE id = $1", [c.id, to]);
    });
    await audit(req, m, "claim_status", "claim", req.params.claimId, { to });
    return { ok: true };
  });

  async function setStatus(q: PoolClient, c: ClaimRow): Promise<ClaimStatus> {
    // A denial from before it was corrected and sent again no longer counts.
    const answers = (await answersOf(q, c.id)).filter((a) => !a.denied || !c.sent_at || a.created_at > c.sent_at).map(plainAnswer);
    const status = claimStatusFrom(c.total_cents - c.prior_paid_cents, answers);
    await q.query("UPDATE claims SET status = $2, updated_at = now() WHERE id = $1", [c.id, status]);
    return status;
  }

  /** The claim to the client's second insurance: made by itself once the first one leaves something to the client, and kept in step while it isn't sent. */
  async function second(q: PoolClient, m: M, c: ClaimRow): Promise<string | null> {
    const answers = (await answersOf(q, c.id)).map(plainAnswer);
    const paid = Math.max(0, answers.reduce((t, a) => t + a.paidCents, 0));
    const existing = (await q.query("SELECT id, status FROM claims WHERE first_claim_id = $1", [c.id])).rows[0];
    if (existing) {
      if (existing.status === "draft") await q.query("UPDATE claims SET prior_paid_cents = $2, updated_at = now() WHERE id = $1", [existing.id, paid]);
      return null;
    }
    if (c.first_claim_id || answers.reduce((t, a) => t + a.clientCents, 0) <= 0) return null;
    const p = (
      await q.query("SELECT s.id FROM client_policies s JOIN client_policies f ON f.id = $1 WHERE f.rank = 1 AND s.client_id = f.client_id AND s.rank = 2 AND s.ended_at IS NULL ORDER BY s.created_at LIMIT 1", [c.policy_id])
    ).rows[0];
    if (!p) return null;
    const details = { ...open<ClaimDetails>(c.details_enc), authNumber: "", resubmission: "" as const, originalRef: "" };
    return newClaim(q, m, { clientId: c.client_id, policyId: p.id, details, priorPaid: paid, firstId: c.id });
  }

  app.post<C>(`${base}/claims/:claimId/answers`, async (req, reply) => {
    const m = await member(req);
    const b = answerBody.parse(req.body);
    if (b.date > m.today) throw new HttpError(400, "invalid_input", "The date is in the future.");
    if (b.denied && (b.paidCents || b.adjustmentCents || b.clientCents)) throw new HttpError(400, "invalid_input", "A denied claim has no amounts. Untick Denied, or clear them.");
    if (!b.denied && !b.paidCents && !b.adjustmentCents && !b.clientCents) throw new HttpError(400, "invalid_input", "Add at least one amount, or tick Denied.");
    const r = await inTransaction(db, async (q) => {
      const c = await claimRow(q, m, req.params.claimId, true);
      if (c.status === "draft" || c.status === "closed") throw new HttpError(409, "wrong_status", c.status === "draft" ? "Mark the claim as sent first." : "This claim is closed. Open it again first.");
      if (claimOpenCents(c.total_cents - c.prior_paid_cents, [...(await answersOf(q, c.id)).map(plainAnswer), b]) < 0) throw new HttpError(400, "invalid_input", "These amounts add up to more than what's left on the claim.");
      const id = (
        await q.query("INSERT INTO claim_answers (business_id, claim_id, answer_date, paid_cents, adjustment_cents, client_cents, method, denied, note_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [
          m.businessId, c.id, b.date, b.paidCents, b.adjustmentCents, b.clientCents, b.method, b.denied, b.note ? crypto.encrypt(b.note) : null, m.userId,
        ])
      ).rows[0].id as string;
      await syncClaimAnswer(q, m.businessId, id, m.userId);
      const status = await setStatus(q, c);
      return { id, status, secondId: await second(q, m, c) };
    });
    await audit(req, m, "answer_add", "claim", req.params.claimId, { status: r.status });
    if (r.secondId) await audit(req, m, "claim_create", "claim", r.secondId, { second: true });
    return reply.status(201).send(r);
  });

  app.delete<{ Params: { id: string; claimId: string; answerId: string } }>(`${base}/claims/:claimId/answers/:answerId`, async (req) => {
    const m = await member(req);
    await inTransaction(db, async (q) => {
      const c = await claimRow(q, m, req.params.claimId, true);
      const r = await q.query("UPDATE claim_answers SET removed_at = now() WHERE id = $1 AND claim_id = $2 AND removed_at IS NULL", [idOf(req.params.answerId), c.id]);
      if (!r.rowCount) throw new HttpError(404, "not_found");
      await syncClaimAnswer(q, m.businessId, req.params.answerId, m.userId);
      if (c.status !== "draft" && c.status !== "closed") await setStatus(q, c);
      await second(q, m, c);
    });
    await audit(req, m, "answer_remove", "claim", req.params.claimId);
    return { ok: true };
  });

  app.get<{ Params: { id: string; claimId: string; file: string } }>(`${base}/claims/:claimId/:file`, async (req, reply) => {
    const m = await member(req);
    const { file } = req.params;
    if (file !== "form.pdf" && file !== "summary.pdf") throw new HttpError(404, "not_found");
    const c = await claimRow(db, m, req.params.claimId);
    const f = await fullClaim(db, m, c);
    if (file === "form.pdf" && c.status === "draft" && claimProblems(f, m.today).some((p) => p.kind === "fix")) throw new HttpError(409, "not_ready", "Fix what's listed first.");
    const nudge = (await db.query("SELECT claim_print_x AS x, claim_print_y AS y FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const pdf = file === "form.pdf" ? await claimFormPdf(f, nudge) : await claimSummaryPdf(f);
    await audit(req, m, file === "form.pdf" ? "claim_print" : "claim_summary", "claim", c.id);
    return reply.header("Content-Type", "application/pdf").header("Content-Disposition", `attachment; filename="claim-${c.number}${file === "form.pdf" ? "" : "-summary"}.pdf"`).header("Cache-Control", "no-store").send(pdf);
  });
}
