/**
 * Insurance billing: paper CMS-1500 (02/12) claims for health, auto and workers' comp insurance.
 *
 * Procedure codes are typed in by each practice: the CPT code set belongs to the American Medical Association and isn't
 * included here. ICD-10-CM diagnosis codes are checked for their shape only; the practice picks them.
 */
export type PayerKind = "medicare" | "medicaid" | "tricare" | "champva" | "group" | "feca" | "other";
/** The boxes across the top of the form. */
export const PAYER_KINDS: Array<{ id: PayerKind; label: string }> = [
  { id: "group", label: "Group health plan" },
  { id: "other", label: "Other (individual plan, auto, workers' comp)" },
  { id: "medicare", label: "Medicare" },
  { id: "medicaid", label: "Medicaid" },
  { id: "tricare", label: "TRICARE" },
  { id: "champva", label: "CHAMPVA" },
  { id: "feca", label: "FECA or black lung" },
];
export const PAYER_KIND_IDS = PAYER_KINDS.map((k) => k.id) as [PayerKind, ...PayerKind[]];

export type Relationship = "self" | "spouse" | "child" | "other";
export const RELATIONSHIPS: Array<{ id: Relationship; label: string }> = [
  { id: "self", label: "Self" },
  { id: "spouse", label: "Spouse" },
  { id: "child", label: "Child" },
  { id: "other", label: "Other" },
];

export interface ClaimPerson {
  lastName: string;
  firstName: string;
  middle: string;
  /** YYYY-MM-DD, or empty. */
  dob: string;
  sex: "M" | "F" | "";
  address: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
}
export const EMPTY_PERSON: ClaimPerson = { lastName: "", firstName: "", middle: "", dob: "", sex: "", address: "", city: "", state: "", zip: "", phone: "" };

export interface ClaimPayer {
  name: string;
  kind: PayerKind;
  address: string;
  city: string;
  state: string;
  zip: string;
}
/** A client's coverage with one payer. */
export interface PolicyDetails {
  memberId: string;
  group: string;
  planName: string;
  relationship: Relationship;
  /** Only when the client isn't the insured. */
  insured: ClaimPerson;
  /** Auto and workers' comp. */
  claimNumber: string;
}
export const EMPTY_POLICY: PolicyDetails = { memberId: "", group: "", planName: "", relationship: "self", insured: EMPTY_PERSON, claimNumber: "" };

export interface ClaimLine {
  date: string;
  /** Two digits; 11 is an office. */
  place: string;
  code: string;
  modifiers: string[];
  /** Which diagnoses it's for: letters A to L, up to 4. */
  pointers: string;
  chargeCents: number;
  units: number;
  providerId: string;
}
export interface ClaimDetails {
  diagnoses: string[];
  lines: ClaimLine[];
  work: boolean;
  auto: boolean;
  autoState: string;
  otherAccident: boolean;
  /** When the illness or injury started, or the accident. */
  onsetDate: string;
  referringName: string;
  referringNpi: string;
  authNumber: string;
  acceptAssignment: boolean;
  /** The client signed to release records (box 12) and to pay the practice (box 13). */
  signatureOnFile: boolean;
  /** Box 22: "7" replaces and "8" cancels a claim the insurer already worked on; empty is a new claim. */
  resubmission: "" | "7" | "8";
  /** The insurer's own number for that earlier claim. */
  originalRef: string;
  /** What the client has paid for these services (box 29, with what other insurance paid). */
  clientPaidCents: number;
}
export const EMPTY_CLAIM: ClaimDetails = {
  diagnoses: [], lines: [], work: false, auto: false, autoState: "", otherAccident: false, onsetDate: "", referringName: "", referringNpi: "", authNumber: "", acceptAssignment: true, signatureOnFile: false, resubmission: "", originalRef: "", clientPaidCents: 0,
};

export interface ClaimPractice {
  name: string;
  address: string;
  phone: string;
  taxId: string;
  npi: string;
  providers: Record<string, { name: string; npi: string }>;
}
/** Everything that goes on one claim. */
export interface FullClaim {
  number: string;
  payer: ClaimPayer;
  patient: ClaimPerson;
  policy: PolicyDetails;
  /** The client's other coverage, if any (boxes 9 to 9d). */
  other: { name: string; policy: PolicyDetails } | null;
  claim: ClaimDetails;
  practice: ClaimPractice;
  /** What other insurance or the client has paid already. */
  paidCents: number;
  /** The date it's printed or sent. */
  date: string;
}

export const MAX_DIAGNOSES = 12;
export const LINES_PER_FORM = 6;
export const DIAGNOSIS_LETTERS = "ABCDEFGHIJKL";

export const cleanCode = (v: string) => v.toUpperCase().replace(/\s+/g, "");
/** The usual way to show an ICD-10-CM code: a dot after the third character. */
export function formatDiagnosis(v: string): string {
  const c = cleanCode(v).replace(/\./g, "");
  return c.length > 3 ? `${c.slice(0, 3)}.${c.slice(3)}` : c;
}
/** The shape of an ICD-10-CM code: a letter, a digit, a digit or letter, then up to four more. */
export const isDiagnosisCode = (v: string) => /^[A-Z]\d[0-9A-Z](\.?[0-9A-Z]{1,4})?$/.test(cleanCode(v));
/** The shape of a procedure code: five letters or digits. */
export const isProcedureCode = (v: string) => /^[A-Z0-9]{4}[A-Z0-9]$/.test(cleanCode(v));
export const isModifier = (v: string) => /^[A-Z0-9]{2}$/.test(cleanCode(v));

/** An NPI's last digit is a check digit (Luhn, with 80840 in front). */
export function isNpi(v: string): boolean {
  if (!/^[12]\d{9}$/.test(v)) return false;
  let sum = 0;
  [...`80840${v}`].reverse().forEach((ch, i) => {
    const n = Number(ch) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  });
  return sum % 10 === 0;
}

export const claimTotal = (c: Pick<ClaimDetails, "lines">): number => c.lines.reduce((t, l) => t + l.chargeCents, 0);
const filled = (v: string) => v.trim().length > 0;

export interface ClaimProblem {
  /** "fix": it can't be sent like this. "check": look at it first. */
  kind: "fix" | "check";
  text: string;
  /** Where to put it right. */
  where: "claim" | "client" | "payer" | "practice" | "phone";
}

function personProblems(p: ClaimPerson, who: string, where: ClaimProblem["where"]): ClaimProblem[] {
  const out: ClaimProblem[] = [];
  const need = (ok: boolean, what: string) => void (ok || out.push({ kind: "fix", where, text: `Add ${who} ${what}.` }));
  need(filled(p.lastName) && filled(p.firstName), "first and last name");
  need(filled(p.dob), "date of birth");
  need(p.sex !== "", "sex as the insurance has it (the form only has M and F)");
  need(filled(p.address) && filled(p.city) && filled(p.state) && filled(p.zip), "address, city, state and ZIP");
  return out;
}

/** What would get a claim sent back, before it's sent (review idea 12). */
export function claimProblems(f: FullClaim, today: string): ClaimProblem[] {
  const out: ClaimProblem[] = [];
  const fix = (where: ClaimProblem["where"], text: string) => void out.push({ kind: "fix", where, text });
  const check = (where: ClaimProblem["where"], text: string) => void out.push({ kind: "check", where, text });
  const { claim: c, policy: p, practice } = f;

  out.push(...personProblems(f.patient, "the client's", "client"));
  if (p.relationship !== "self") out.push(...personProblems(p.insured, "the insured person's", "client"));
  if (!filled(p.memberId) && !filled(p.claimNumber)) fix("client", "Add the member ID, or the claim number for auto or workers' comp.");
  if (!filled(f.payer.address) || !filled(f.payer.city) || !filled(f.payer.state) || !filled(f.payer.zip)) fix("payer", "Add the insurance company's claims address.");

  if (!filled(practice.taxId)) fix("practice", "Add your tax ID.");
  else if (practice.taxId.replace(/\D/g, "").length !== 9) fix("practice", "Your tax ID should have 9 digits.");
  if (!filled(practice.npi)) check("practice", "Your business has no NPI. The provider's NPI is used as the billing NPI.");
  else if (!isNpi(practice.npi)) fix("practice", "Your business NPI has a wrong digit. Check it.");
  if (!filled(practice.address)) fix("practice", "Add your business address.");
  if (!filled(practice.phone)) check("phone", "Your business phone number is missing.");

  if (!c.diagnoses.length) fix("claim", "Add at least one diagnosis code.");
  if (c.diagnoses.length > MAX_DIAGNOSES) fix("claim", `A claim holds up to ${MAX_DIAGNOSES} diagnosis codes.`);
  for (const d of c.diagnoses) if (!isDiagnosisCode(d)) fix("claim", `"${d}" doesn't look like an ICD-10 code, like M54.50.`);
  if (new Set(c.diagnoses.map((d) => formatDiagnosis(d))).size !== c.diagnoses.length) fix("claim", "The same diagnosis code is there twice.");

  if (!c.lines.length) fix("claim", "Add at least one service.");
  const seen = new Set<string>();
  const used = new Set<string>();
  c.lines.forEach((l, i) => {
    const n = `Service ${i + 1}`;
    if (!filled(l.date)) fix("claim", `${n}: add the date.`);
    else if (l.date > today) fix("claim", `${n}: the date is in the future.`);
    else if ((Date.parse(today) - Date.parse(l.date)) / 86_400_000 > 90) check("claim", `${n} was more than 90 days ago. Many insurers have a deadline for sending claims; check this one's.`);
    if (!/^\d{2}$/.test(l.place)) fix("claim", `${n}: the place of service is 2 digits (11 is an office).`);
    if (!isProcedureCode(l.code)) fix("claim", `${n}: the procedure code is 5 letters or digits.`);
    if (l.modifiers.length > 4 || l.modifiers.some((m) => !isModifier(m))) fix("claim", `${n}: modifiers are 2 letters or digits each, up to 4.`);
    if (!filled(l.pointers)) fix("claim", `${n}: choose which diagnosis it's for.`);
    else if (l.pointers.length > 4) fix("claim", `${n}: choose up to 4 diagnoses.`);
    for (const x of l.pointers) {
      used.add(x);
      if (DIAGNOSIS_LETTERS.indexOf(x) < 0 || DIAGNOSIS_LETTERS.indexOf(x) >= c.diagnoses.length) fix("claim", `${n}: diagnosis ${x} isn't on this claim.`);
    }
    if (l.chargeCents <= 0) fix("claim", `${n}: add the charge.`);
    if (!Number.isInteger(l.units) || l.units < 1) fix("claim", `${n}: units must be 1 or more.`);
    const who = practice.providers[l.providerId];
    if (!who) fix("claim", `${n}: choose who did it.`);
    else if (!who.npi) fix("practice", `Add ${who.name}'s NPI.`);
    else if (!isNpi(who.npi)) fix("practice", `${who.name}'s NPI has a wrong digit. Check it.`);
    const key = `${l.date}|${cleanCode(l.code)}|${l.modifiers.map(cleanCode).join()}`;
    if (seen.has(key)) check("claim", `${n} is the same date and code as another service here. Insurers often refuse the second one; use units or a modifier if both are right.`);
    seen.add(key);
  });
  c.diagnoses.forEach((d, i) => {
    if (c.lines.length && !used.has(DIAGNOSIS_LETTERS[i]!)) check("claim", `No service points to diagnosis ${DIAGNOSIS_LETTERS[i]} (${formatDiagnosis(d)}).`);
  });

  if (c.auto && !/^[A-Z]{2}$/.test(c.autoState)) fix("claim", "Choose the state where the auto accident happened.");
  if ((c.auto || c.work || c.otherAccident) && !filled(c.onsetDate)) fix("claim", "Add the date of the accident or injury.");
  if (c.onsetDate && c.onsetDate > today) fix("claim", "The accident or illness date is in the future.");
  if ((c.auto || c.work) && !filled(p.claimNumber)) check("client", "Auto and workers' comp insurers usually need their claim number.");
  if (filled(c.referringName) && !filled(c.referringNpi)) check("claim", "The referring provider's NPI is missing.");
  if (filled(c.referringNpi) && !isNpi(c.referringNpi)) fix("claim", "The referring provider's NPI has a wrong digit. Check it.");
  if (c.resubmission && !filled(c.originalRef)) fix("claim", "Add the insurer's number for the earlier claim (it's on their answer).");
  if (f.paidCents > claimTotal(c)) fix("claim", "More is marked as paid already than the claim's total.");
  if (!c.signatureOnFile) fix("claim", "Have the client sign to release their records and to have the insurance pay you, then tick that box.");
  // The same missing NPI on several services is said once.
  return out.filter((x, i) => out.findIndex((y) => y.text === x.text) === i);
}

// ---- After it's sent ------------------------------------------------------------------------

export type ClaimStatus = "draft" | "sent" | "partly_paid" | "paid" | "denied" | "closed";
export const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  draft: "Not sent yet",
  sent: "Waiting",
  partly_paid: "Paid in part",
  paid: "Finished",
  denied: "Denied",
  closed: "Closed",
};
/** Days without an answer before a claim is worth a call. */
export const CLAIM_LATE_DAYS = 30;

export interface ClaimAnswer {
  paidCents: number;
  /** Written off because of the insurer's contract. */
  adjustmentCents: number;
  /** The client's part: copay, coinsurance, deductible. */
  clientCents: number;
  denied: boolean;
}
/** What the insurer hasn't dealt with yet. */
export const claimOpenCents = (totalCents: number, answers: ClaimAnswer[]): number => totalCents - answers.reduce((t, a) => t + a.paidCents + a.adjustmentCents + a.clientCents, 0);

/** Where a sent claim stands from the insurer's answers, oldest first. */
export function claimStatusFrom(totalCents: number, answers: ClaimAnswer[]): ClaimStatus {
  if (!answers.length) return "sent";
  if (answers[answers.length - 1]!.denied) return "denied";
  if (claimOpenCents(totalCents, answers) <= 0) return "paid";
  return answers.some((a) => a.paidCents || a.adjustmentCents || a.clientCents) ? "partly_paid" : "sent";
}

// ---- Printing -------------------------------------------------------------------------------

export interface FormText {
  /** Line (6 to the inch) and column (10 to the inch), both from 1. */
  line: number;
  col: number;
  text: string;
}

const plain = (v: string) => v.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").toUpperCase();
/** Names and addresses go on the form without punctuation. */
const words = (v: string) => plain(v).replace(/[^A-Z0-9 &/-]/g, " ").replace(/\s+/g, " ").trim();
const digits = (v: string) => v.replace(/\D/g, "");
const personName = (p: ClaimPerson) => [p.lastName, p.firstName, p.middle].map(words).filter(Boolean).join(", ");
const money = (cents: number) => `${Math.floor(cents / 100)} ${String(cents % 100).padStart(2, "0")}`;

/** One practice address into its street and its last line. */
function addressLines(address: string): [string, string] {
  const rows = address.split(/\n/).map((r) => r.trim()).filter(Boolean);
  if (rows.length > 1) return [rows.slice(0, -1).join(" "), rows[rows.length - 1]!];
  const cut = (rows[0] ?? "").indexOf(",");
  return cut < 0 ? [rows[0] ?? "", ""] : [rows[0]!.slice(0, cut), rows[0]!.slice(cut + 1).trim()];
}

/** The claim's services in sheets of six: each sheet is its own form with its own total. */
export function claimSheets(f: FullClaim): FullClaim[] {
  const sheets: FullClaim[] = [];
  for (let i = 0; i < Math.max(1, f.claim.lines.length); i += LINES_PER_FORM) {
    sheets.push({ ...f, paidCents: i === 0 ? f.paidCents : 0, claim: { ...f.claim, lines: f.claim.lines.slice(i, i + LINES_PER_FORM) } });
  }
  return sheets;
}

/** Where each thing goes on the red CMS-1500 (02/12) form, for one sheet (up to six services). */
export function cms1500Text(f: FullClaim): FormText[] {
  const out: FormText[] = [];
  const put = (line: number, col: number, max: number, text: string) => {
    const t = plain(text).slice(0, max).trimEnd();
    if (t) out.push({ line, col, text: t });
  };
  const right = (line: number, col: number, width: number, text: string) => put(line, col, width, text.padStart(width));
  const x = (line: number, col: number) => put(line, col, 1, "X");
  const date = (line: number, col: number, d: string) => {
    if (!d) return;
    put(line, col, 2, d.slice(5, 7));
    put(line, col + 3, 2, d.slice(8, 10));
    put(line, col + 6, 4, d.slice(0, 4));
  };
  const { patient: pt, policy: p, claim: c, practice } = f;
  const insured = p.relationship === "self" ? pt : p.insured;
  const phone = (line: number, col: number, v: string) => {
    const n = digits(v).slice(-10);
    if (n.length !== 10) return;
    put(line, col, 3, n.slice(0, 3));
    put(line, col + 4, 7, n.slice(3));
  };

  put(2, 41, 31, words(f.payer.name));
  put(3, 41, 31, words(f.payer.address));
  put(4, 41, 31, words(`${f.payer.city} ${f.payer.state} ${f.payer.zip}`));

  x(8, { medicare: 1, medicaid: 8, tricare: 15, champva: 24, group: 31, feca: 39, other: 45 }[f.payer.kind]);
  // Box 1a: auto and workers' comp use the insurer's claim number.
  put(8, 50, 28, (p.memberId || p.claimNumber).replace(/[^A-Za-z0-9]/g, ""));
  put(10, 1, 28, personName(pt));
  date(10, 31, pt.dob);
  if (pt.sex) x(10, pt.sex === "M" ? 42 : 47);
  put(10, 50, 28, personName(insured));
  put(12, 1, 28, words(pt.address));
  x(12, { self: 33, spouse: 38, child: 42, other: 47 }[p.relationship]);
  put(12, 50, 28, words(insured.address));
  put(14, 1, 20, words(pt.city));
  put(14, 26, 2, pt.state);
  put(14, 50, 20, words(insured.city));
  put(14, 74, 2, insured.state);
  put(16, 1, 10, pt.zip);
  phone(16, 15, pt.phone);
  put(16, 50, 10, insured.zip);
  phone(16, 65, insured.phone);

  if (f.other) {
    put(18, 1, 28, personName(f.other.policy.relationship === "self" ? pt : f.other.policy.insured));
    put(20, 1, 28, words(f.other.policy.group || f.other.policy.memberId));
    put(26, 1, 28, words(f.other.policy.planName || f.other.name));
  }
  put(18, 50, 28, words(p.group || (f.payer.kind === "medicare" ? "NONE" : "")));
  x(20, c.work ? 35 : 41);
  x(22, c.auto ? 35 : 41);
  if (c.auto) put(22, 45, 2, c.autoState);
  x(24, c.otherAccident ? 35 : 41);
  date(20, 53, insured.dob);
  if (insured.sex) x(20, insured.sex === "M" ? 68 : 75);
  if (p.claimNumber) {
    // Box 11b: Y4 marks a property and casualty claim number.
    put(22, 50, 2, "Y4");
    put(22, 53, 25, p.claimNumber.replace(/[^A-Za-z0-9]/g, ""));
  }
  put(24, 50, 28, words(p.planName));
  x(26, f.other ? 52 : 57);
  if (c.signatureOnFile) {
    put(29, 7, 17, "Signature on file");
    put(29, 55, 17, "Signature on file");
  }
  if (c.onsetDate) {
    date(32, 2, c.onsetDate);
    put(32, 16, 3, "431");
  }
  if (c.referringName) {
    put(34, 1, 2, "DN");
    put(34, 4, 25, words(c.referringName));
    put(34, 33, 10, c.referringNpi);
  }
  x(36, 57);
  // 0 means ICD-10.
  put(37, 42, 1, "0");
  c.diagnoses.slice(0, MAX_DIAGNOSES).forEach((d, i) => put(38 + Math.floor(i / 4), [3, 16, 29, 42][i % 4]!, 8, cleanCode(d).replace(/\./g, "")));
  if (c.resubmission) {
    put(38, 50, 1, c.resubmission);
    put(38, 62, 15, c.originalRef.replace(/[^A-Za-z0-9]/g, ""));
  }
  put(40, 50, 28, c.authNumber.replace(/[^A-Za-z0-9]/g, ""));

  c.lines.forEach((l, i) => {
    const line = 44 + i * 2;
    for (const col of [1, 10]) {
      put(line, col, 2, l.date.slice(5, 7));
      put(line, col + 3, 2, l.date.slice(8, 10));
      put(line, col + 6, 2, l.date.slice(2, 4));
    }
    put(line, 19, 2, l.place);
    put(line, 25, 5, cleanCode(l.code));
    put(line, 33, 11, l.modifiers.map(cleanCode).join(" "));
    put(line, 45, 4, l.pointers);
    right(line, 50, 8, money(l.chargeCents));
    right(line, 59, 3, String(l.units));
    put(line, 68, 10, practice.providers[l.providerId]?.npi ?? "");
  });

  const first = practice.providers[c.lines[0]?.providerId ?? ""];
  const tax = digits(practice.taxId);
  put(56, 1, 15, tax);
  // Written like a Social Security number (123-45-6789), it is one.
  x(56, /^\d{3}-\d{2}-\d{4}$/.test(practice.taxId.trim()) ? 17 : 19);
  put(56, 23, 14, f.number);
  x(56, c.acceptAssignment ? 38 : 43);
  right(56, 52, 8, money(claimTotal(c)));
  if (f.paidCents) right(56, 62, 8, money(f.paidCents));
  const [street, last] = addressLines(practice.address);
  phone(57, 66, practice.phone);
  for (const col of [23, 50]) {
    put(58, col, 25, words(practice.name));
    put(59, col, 25, words(street));
    put(60, col, 25, words(last));
  }
  put(60, 1, 21, words(first?.name ?? ""));
  if (f.date) put(61, 6, 10, `${f.date.slice(5, 7)} ${f.date.slice(8, 10)} ${f.date.slice(0, 4)}`);
  const npi = practice.npi || first?.npi || "";
  put(61, 23, 10, npi);
  put(61, 50, 10, npi);
  return out.sort((a, b) => a.line - b.line || a.col - b.col);
}
