import type { PoolClient } from "pg";
import {
  EMPTY_CLAIM, claimAnswersFrom, claimFromVisits, claimTotal, utcToZoned,
  type ClaimDetails, type InsuranceIntake, type SoapContent, type VisitToBill,
} from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

/** Insurance billing is on: a health business that turned it on in Modules. `b` is the businesses table's name in the query. */
export const billsInsuranceSql = (b: string) => `(${b}.hipaa AND NOT 'insurance' = ANY(${b}.menu_off))`;
export const billsInsurance = async (q: Q, businessId: string): Promise<boolean> =>
  (await q.query(`SELECT ${billsInsuranceSql("b")} AS yes FROM businesses b WHERE b.id = $1`, [businessId])).rows[0]?.yes === true;

/** The client's latest insurance form that's in use (compared with the card, or the same as on file). */
export async function insuranceFormInUse(q: Q, crypto: FieldCrypto, clientId: string): Promise<{ id: string; signedAt: Date; content: InsuranceIntake } | null> {
  const f = (
    await q.query(
      "SELECT f.id, f.signed_at, f.content_enc FROM intake_forms f JOIN intake_insurance_checks k ON k.form_id = f.id WHERE f.client_id = $1 AND f.kind = 'insurance' AND k.status IN ('used','nothing') ORDER BY f.signed_at DESC LIMIT 1",
      [clientId],
    )
  ).rows[0];
  return f ? { id: f.id, signedAt: f.signed_at, content: JSON.parse(crypto.decrypt(f.content_enc)) as InsuranceIntake } : null;
}

/**
 * What the client's next claim starts with: the last claim's diagnoses and answers, and the accident and
 * signature from their form when it's newer than that claim (or there's no claim yet).
 */
export async function claimStart(q: Q, crypto: FieldCrypto, clientId: string): Promise<ClaimDetails> {
  const last = (await q.query("SELECT details_enc, created_at FROM claims WHERE client_id = $1 ORDER BY number DESC LIMIT 1", [clientId])).rows[0];
  const form = await insuranceFormInUse(q, crypto, clientId);
  const start: ClaimDetails = last
    ? { ...(JSON.parse(crypto.decrypt(last.details_enc)) as ClaimDetails), lines: [], resubmission: "", originalRef: "", clientPaidCents: 0 }
    : EMPTY_CLAIM;
  if (!form?.content.using) return start;
  const said = claimAnswersFrom(form.content);
  return !last || form.signedAt > last.created_at ? { ...start, ...said } : { ...start, signatureOnFile: start.signatureOnFile || said.signatureOnFile };
}

export async function insertClaim(
  c: Q,
  crypto: FieldCrypto,
  v: { businessId: string; userId: string; clientId: string; policyId: string; details: ClaimDetails; priorPaid?: number; firstId?: string; noteId?: string },
): Promise<{ id: string; number: number }> {
  const number = (await c.query("UPDATE businesses SET claim_next_number = claim_next_number + 1 WHERE id = $1 RETURNING claim_next_number - 1 AS n", [v.businessId])).rows[0].n as number;
  const id = (
    await c.query(
      "INSERT INTO claims (business_id, client_id, policy_id, number, details_enc, total_cents, prior_paid_cents, first_claim_id, created_by, note_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
      [v.businessId, v.clientId, v.policyId, number, crypto.encrypt(JSON.stringify(v.details)), claimTotal(v.details), v.priorPaid ?? 0, v.firstId ?? null, v.userId, v.noteId ?? null],
    )
  ).rows[0].id as string;
  return { id, number };
}

/** A note's picked services with today's charges; codes the practice removed since are left out. */
export async function noteServices(q: Q, businessId: string, content: SoapContent): Promise<VisitToBill["services"]> {
  const ids = (content.billing?.services ?? []).map((s) => s.id);
  if (!ids.length) return [];
  const rows = (await q.query("SELECT id, code, modifiers, charge_cents, units FROM procedure_codes WHERE business_id = $1 AND id = ANY($2::uuid[])", [businessId, ids])).rows;
  return ids.flatMap((id) => rows.filter((r) => r.id === id)).map((r) => ({ code: r.code, modifiers: r.modifiers, chargeCents: r.charge_cents, units: r.units }));
}

export type NoteClaim = { id: string; number: number } | "off" | "nothing_picked" | "no_insurance" | "to_check" | "billed";

/** The draft claim from a note that's being signed (owner, 2026-12-22), or why there is none. Never sent by itself. */
export async function claimFromNote(
  q: Q,
  crypto: FieldCrypto,
  note: { id: string; businessId: string; clientId: string; appointmentId: string | null; visitDate: string | null; authorId: string; content: SoapContent },
): Promise<NoteClaim> {
  const b = (await q.query(`SELECT timezone, ${billsInsuranceSql("b")} AS on FROM businesses b WHERE id = $1`, [note.businessId])).rows[0];
  if (!b?.on) return "off";
  const billing = note.content.billing;
  if (!billing?.diagnoses.length && !billing?.services.length) return "nothing_picked";
  const policy = (await q.query("SELECT id FROM client_policies WHERE client_id = $1 AND ended_at IS NULL ORDER BY rank, created_at LIMIT 1", [note.clientId])).rows[0];
  if (!policy) {
    const waiting = (await q.query("SELECT 1 FROM intake_insurance_checks k JOIN intake_forms f ON f.id = k.form_id WHERE f.client_id = $1 AND k.status = 'waiting'", [note.clientId])).rowCount;
    return waiting ? "to_check" : "no_insurance";
  }
  const date = note.visitDate ?? utcToZoned(Date.now(), b.timezone).date;
  const claims = (await q.query("SELECT details_enc FROM claims WHERE client_id = $1", [note.clientId])).rows;
  if (claims.some((k) => (JSON.parse(crypto.decrypt(k.details_enc)) as ClaimDetails).lines.some((l) => l.date === date))) return "billed";
  let services = await noteServices(q, note.businessId, note.content);
  // None picked: what the practice tied to the booked service.
  if (!services.length && note.appointmentId) {
    services = (
      await q.query("SELECT p.code, p.modifiers, p.charge_cents, p.units FROM procedure_codes p JOIN appointments a ON a.service_id = p.service_id WHERE p.business_id = $1 AND a.id = $2 ORDER BY p.code, p.created_at", [note.businessId, note.appointmentId])
    ).rows.map((r) => ({ code: r.code, modifiers: r.modifiers, chargeCents: r.charge_cents, units: r.units }));
  }
  const details = claimFromVisits(await claimStart(q, crypto, note.clientId), [{ date, providerId: note.authorId, diagnoses: billing.diagnoses, services }]);
  return insertClaim(q, crypto, { businessId: note.businessId, userId: note.authorId, clientId: note.clientId, policyId: policy.id, details, noteId: note.id });
}
