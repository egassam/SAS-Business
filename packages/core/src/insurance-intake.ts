/**
 * The insurance part of the intake form (owner, 2026-12-22: "the intake form should take as much information as we
 * need for the insurance billing"). The client types it once; after staff compare it with the card, it fills in the
 * client's details, coverage and claims. The questions are checked here so the page and the server agree.
 */
import { DIAGNOSIS_LETTERS, EMPTY_CLAIM, EMPTY_PERSON, MAX_DIAGNOSES, cleanCode, formatDiagnosis, type ClaimDetails, type ClaimLine, type ClaimPerson, type PolicyDetails, type Relationship } from "./insurance.js";

export interface IntakePolicy {
  company: string;
  memberId: string;
  group: string;
  planName: string;
  /** Auto and workers' comp. */
  claimNumber: string;
  relationship: Relationship;
  /** Only when the insurance is in someone else's name. */
  insured: ClaimPerson;
}
/** Front and back of two cards. */
export const MAX_CARDS_PER_FORM = 4;
export type AccidentKind = "" | "none" | "auto" | "work" | "other";
export interface InsuranceIntake {
  /** Null until answered. */
  using: boolean | null;
  person: ClaimPerson;
  /** The one that pays first, then the second if there is one. */
  policies: IntakePolicy[];
  accident: { kind: AccidentKind; date: string; state: string };
  permission: { text: string; agreed: boolean };
}
export const EMPTY_INTAKE_POLICY: IntakePolicy = { company: "", memberId: "", group: "", planName: "", claimNumber: "", relationship: "self", insured: EMPTY_PERSON };
export const EMPTY_INSURANCE_INTAKE: InsuranceIntake = { using: null, person: EMPTY_PERSON, policies: [EMPTY_INTAKE_POLICY], accident: { kind: "", date: "", state: "" }, permission: { text: "", agreed: false } };
export const ACCIDENT_LABELS: Record<Exclude<AccidentKind, "">, string> = { none: "No", auto: "Yes, a car accident", work: "Yes, at work", other: "Yes, another accident" };

/** Starter wording for boxes 12 and 13 of the claim form. The practice can change it; a lawyer should look at it. */
export const DEFAULT_INSURANCE_PERMISSION = [
  "I allow this business to share the parts of my health record needed to bill my insurance with the insurance companies I listed on this form, and with those who process claims for them.",
  "I ask my insurance companies to pay this business directly for the services I receive here.",
  "I understand that my insurance may not pay for everything, and that I am responsible for what it doesn't pay, as its rules allow.",
  "I can take this permission back at any time by telling this business in writing. That doesn't undo what was already shared or billed.",
].join("\n\n");

const filled = (v: string) => v.trim().length > 0;

function personProblems(p: ClaimPerson, today: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!filled(p.firstName)) out.firstName = "Enter the first name.";
  if (!filled(p.lastName)) out.lastName = "Enter the last name.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.dob) || p.dob > today || p.dob < "1900-01-01") out.dob = "Enter the date of birth.";
  if (!p.sex) out.sex = "Choose F or M, as the insurance has it.";
  if (!filled(p.address)) out.address = "Enter the street address.";
  if (!filled(p.city)) out.city = "Enter the city.";
  if (!/^[A-Za-z]{2}$/.test(p.state.trim())) out.state = "Enter the state's 2 letters.";
  if (!/^\d{5}(-?\d{4})?$/.test(p.zip.trim())) out.zip = "Enter the ZIP code (5 or 9 digits).";
  return out;
}

/** Problems by field, in the client's words. Empty when it's fine. */
export function insuranceIntakeProblems(v: InsuranceIntake, today: string): Record<string, string> {
  if (v.using === null) return { using: "Say if you want us to bill your insurance." };
  if (!v.using) return {};
  const out: Record<string, string> = {};
  const add = (at: string, o: Record<string, string>) => void Object.entries(o).forEach(([k, t]) => (out[`${at}.${k}`] = t));
  add("person", personProblems(v.person, today));
  if (!v.policies.length) out["policies.0.company"] = "Enter the insurance company's name.";
  v.policies.slice(0, 2).forEach((p, i) => {
    const at = `policies.${i}`;
    if (!filled(p.company)) out[`${at}.company`] = "Enter the insurance company's name.";
    if (!filled(p.memberId) && !filled(p.claimNumber)) out[`${at}.memberId`] = "Enter the member ID on the card, or the claim number for a car or work accident.";
    if (p.relationship !== "self") add(`${at}.insured`, personProblems(p.insured, today));
  });
  const a = v.accident;
  if (!a.kind) out["accident.kind"] = "Say if this is because of an accident.";
  else if (a.kind !== "none") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date) || a.date > today) out["accident.date"] = "Enter the date of the accident.";
    if (a.kind === "auto" && !/^[A-Za-z]{2}$/.test(a.state.trim())) out["accident.state"] = "Enter the state where it happened (2 letters).";
  }
  if (!v.permission.agreed) out["permission.agreed"] = "Check the box to let us bill your insurance.";
  return out;
}

const cleanPerson = (p: ClaimPerson): ClaimPerson => ({
  lastName: p.lastName.trim(), firstName: p.firstName.trim(), middle: p.middle.trim(), dob: p.dob, sex: p.sex, address: p.address.trim(), city: p.city.trim(), state: p.state.trim().toUpperCase(), zip: p.zip.trim(), phone: p.phone.trim(),
});
/** Trimmed, without answers to questions that weren't asked. */
export function cleanInsuranceIntake(v: InsuranceIntake): InsuranceIntake {
  if (!v.using) return { ...EMPTY_INSURANCE_INTAKE, using: false, policies: [] };
  const a = v.accident;
  const hurt = a.kind !== "none" && a.kind !== "";
  return {
    using: true,
    person: cleanPerson(v.person),
    policies: v.policies.slice(0, 2).map((p) => ({
      company: p.company.trim(), memberId: p.memberId.trim(), group: p.group.trim(), planName: p.planName.trim(), claimNumber: p.claimNumber.trim(), relationship: p.relationship, insured: p.relationship === "self" ? EMPTY_PERSON : cleanPerson(p.insured),
    })),
    accident: { kind: a.kind, date: hurt ? a.date : "", state: a.kind === "auto" ? a.state.trim().toUpperCase() : "" },
    permission: v.permission,
  };
}

export const policyDetailsOf = (p: IntakePolicy): PolicyDetails => ({ memberId: p.memberId, group: p.group, planName: p.planName, relationship: p.relationship, insured: p.insured, claimNumber: p.claimNumber });
/** "Blue Cross, Inc." and "blue cross inc" are the same company. */
export const companyKey = (name: string) => name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");

/** Whether the form says just what's on file already, so there's nothing for staff to check. */
export function sameInsurance(v: InsuranceIntake, onFile: { person: ClaimPerson | null; policies: Array<{ company: string; details: PolicyDetails }> }): boolean {
  if (!v.using) return !onFile.policies.length;
  const key = (person: ClaimPerson, policies: Array<{ company: string; details: PolicyDetails }>) =>
    JSON.stringify([cleanPerson(person), policies.map((p) => [companyKey(p.company), p.details.memberId, p.details.group, p.details.planName, p.details.claimNumber, p.details.relationship, p.details.relationship === "self" ? null : cleanPerson(p.details.insured)])]);
  return !!onFile.person && key(v.person, v.policies.map((p) => ({ company: p.company, details: policyDetailsOf(p) }))) === key(onFile.person, onFile.policies);
}

/** What a claim takes from the form: the accident, and that the client signed. */
export function claimAnswersFrom(v: InsuranceIntake): Pick<ClaimDetails, "work" | "auto" | "autoState" | "otherAccident" | "onsetDate" | "signatureOnFile"> {
  const a = v.accident;
  return { work: a.kind === "work", auto: a.kind === "auto", autoState: a.kind === "auto" ? a.state : "", otherAccident: a.kind === "other", onsetDate: a.date, signatureOnFile: v.using === true && v.permission.agreed };
}

// ---- From the SOAP note to the claim ---------------------------------------------------------

/** What the provider picked for the claim in a SOAP note: diagnosis codes, and the practice's own service codes. */
export interface NoteBilling {
  diagnoses: string[];
  /** `id` is the practice's code; the rest is as it was when picked. */
  services: Array<{ id: string; code: string; modifiers: string[]; label: string }>;
}
export const EMPTY_NOTE_BILLING: NoteBilling = { diagnoses: [], services: [] };

export interface VisitToBill {
  date: string;
  providerId: string;
  diagnoses: string[];
  services: Array<{ code: string; modifiers: string[]; chargeCents: number; units: number }>;
}
/** A claim from visits: their notes' diagnoses if they have any (else the ones to start with), each service pointing to its own visit's. */
export function claimFromVisits(start: ClaimDetails, visits: VisitToBill[]): ClaimDetails {
  const noted = [...new Set(visits.flatMap((v) => v.diagnoses.map(formatDiagnosis)))].slice(0, MAX_DIAGNOSES);
  const diagnoses = noted.length ? noted : start.diagnoses;
  const lines = visits.flatMap((v): ClaimLine[] => {
    const own = v.diagnoses.map((d) => DIAGNOSIS_LETTERS[diagnoses.indexOf(formatDiagnosis(d))] ?? "").join("").slice(0, 4);
    const line = { date: v.date, place: "11", pointers: own || (diagnoses.length ? "A" : ""), providerId: v.providerId };
    return (v.services.length ? v.services : [{ code: "", modifiers: [], chargeCents: 0, units: 1 }]).map((s) => ({ ...line, code: cleanCode(s.code), modifiers: s.modifiers, chargeCents: s.chargeCents, units: s.units }));
  });
  return { ...EMPTY_CLAIM, ...start, diagnoses, lines };
}
