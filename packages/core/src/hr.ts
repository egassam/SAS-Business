/**
 * HR: the onboarding packet for a new employee or 1099 contractor (owner, 2026-12-18:
 * "an easy packet for onboarding a new employee or 1099 ... everything needed to be able
 * to manage a new staff member and do payroll").
 *
 * The owner starts a packet (who, employee or contractor, job, start date, pay, which
 * documents to sign); the new hire fills it in from a private link on their phone; the
 * owner reviews it, finishes the I-9 (employees) and adds the person to payroll.
 *
 * Employee: contact and emergency contact, federal W-4 and the state's form, I-9 Section 1,
 * direct deposit, licenses, documents to sign. The owner: I-9 Section 2, the new-hire report.
 * Contractor: contact, W-9, how they're paid, license and insurance, documents to sign.
 *
 * The forms follow the IRS and USCIS forms but are not those forms. Keep the printed packet
 * (with the signatures) with your records, and have an accountant or attorney look it over.
 */
import { newHireRegistry } from "./new-hire-registry.js";
import { FILING_STATUSES, type FederalW4, type FilingStatus } from "./payroll.js";
import type { StateW4 } from "./payroll-state-tax.js";
import { defaultStaffAgreement } from "./roles.js";

export const HR_KINDS = ["employee", "contractor"] as const;
export type HrKind = (typeof HR_KINDS)[number];
export const HR_KIND_LABELS: Record<HrKind, string> = { employee: "Employee (W-2)", contractor: "1099 contractor" };

/** Days a new hire's link works. */
export const HR_LINK_DAYS = 14;
/** Licenses and insurance: the owner is told this many days before they expire. */
export const HR_EXPIRING_DAYS = 30;
/** Federal rule: report a new employee to the state's new-hire registry within 20 days of hire (some states ask sooner). */
export const NEW_HIRE_REPORT_DAYS = 20;

// ---- Documents to sign ---------------------------------------------------------------------

export const HR_DOC_KINDS = ["offer_letter", "contractor_offer", "contractor_agreement", "confidentiality", "confidentiality_contractor", "handbook", "custom"] as const;
export type HrDocKind = (typeof HR_DOC_KINDS)[number];
export type HrAppliesTo = HrKind | "both";

export interface HrDocTemplate {
  kind: Exclude<HrDocKind, "custom">;
  title: string;
  appliesTo: HrAppliesTo;
  /** Text with {{name}}, {{business}}, {{jobTitle}}, {{startDate}}, {{pay}} and {{state}} filled in for each person. */
  body: string;
}

/** The words that are filled in for each person. */
export const HR_PLACEHOLDERS = ["name", "business", "jobTitle", "startDate", "pay", "state"] as const;

/** The offer letter's next step (owner, 2026-12-25). What to bring for the I-9 is shown when they send their packet. */
const OFFER_NEXT_STEP = "Next step: if you accept this offer, we will email you your employee packet to fill out and sign.";
/** The paragraph it replaced, so letters nobody changed can be brought up to date. */
const OLD_OFFER_FIRST_DAY =
  "Your first day: please bring the original documents that show who you are and that you may work in the United States (for Form I-9). You can see the list of acceptable documents at uscis.gov/i-9.";
/** The app's offer letter as it read before that, from the one it has now. */
export const oldOfferLetter = (body: string) => body.replace(OFFER_NEXT_STEP, OLD_OFFER_FIRST_DAY);

/** The app's ready-made documents. The owner can change the words (or upload their own). Have an attorney look them over. */
export function hrDocTemplates(business: string): HrDocTemplate[] {
  return [
    {
      kind: "offer_letter",
      title: "Offer letter",
      appliesTo: "employee",
      body: [
        "Dear {{name}},",
        "{{business}} is pleased to offer you the position of {{jobTitle}}, starting on {{startDate}}.",
        "Pay: {{pay}}, paid on the business's regular payday, less the taxes and other amounts the law requires to be withheld. Hourly employees are paid overtime as the law requires.",
        OFFER_NEXT_STEP,
        "Employment with {{business}} is at will where the law of {{state}} allows it: you or the business may end it at any time, with or without a reason or notice. Nothing in this letter promises employment for any length of time.",
        "This offer depends on your completing the new-hire paperwork, including Form I-9, and on any license your job requires being current.",
        "By signing, you accept this offer.",
      ].join("\n\n"),
    },
    {
      // Sent on its own (HR, Make an offer), before the agreement. Nothing in it treats them as an employee.
      kind: "contractor_offer",
      title: "Offer letter (contractor)",
      appliesTo: "contractor",
      body: [
        "Dear {{name}},",
        "{{business}} would like to work with you as an independent contractor providing {{jobTitle}} services, starting on {{startDate}}.",
        "Pay: {{pay}}. The business does not withhold taxes; you pay your own income and self-employment taxes.",
        "You would be an independent contractor, not an employee. You decide how to do the work, and you may work for others.",
        "This offer depends on your completing Form W-9, signing the business's independent contractor agreement, which has the full terms, and keeping any license and insurance your work needs current.",
        "By signing, you accept this offer.",
      ].join("\n\n"),
    },
    {
      kind: "contractor_agreement",
      title: "Independent contractor agreement",
      appliesTo: "contractor",
      body: [
        "This agreement is between {{business}} (\"the business\") and {{name}} (\"the contractor\"), starting {{startDate}}.",
        "1. Services. The contractor will provide {{jobTitle}} services for the business's clients.",
        "2. Pay. {{pay}}. The contractor sends the business what it needs to pay them (Form W-9). The business does not withhold taxes; the contractor pays their own income and self-employment taxes. The business reports payments on Form 1099-NEC when the law requires it.",
        "3. Independent business. The contractor is not an employee. The contractor decides how to do the work, may set their own hours within the times the business is open, may work for others, and gets no employee benefits. The contractor supplies their own tools and training unless both agree otherwise in writing.",
        "4. License and insurance. The contractor keeps any license their work needs current, and keeps their own professional liability insurance, and gives the business a copy of each when asked.",
        "5. Confidentiality. The contractor keeps client information private, follows the business's privacy rules (including HIPAA where it applies), and returns or destroys client information when this agreement ends.",
        "6. Ending. Either side may end this agreement at any time by telling the other in writing. The business pays for services already provided.",
        "7. Law. The law of {{state}} applies.",
        "By signing, both sides agree to the above.",
      ].join("\n\n"),
    },
    { kind: "confidentiality", title: "Confidentiality agreement", appliesTo: "employee", body: defaultStaffAgreement(business) },
    { kind: "confidentiality_contractor", title: "Confidentiality agreement (contractor)", appliesTo: "contractor", body: contractorConfidentiality() },
    {
      kind: "handbook",
      title: "Employee handbook acknowledgment",
      appliesTo: "employee",
      body: [
        "I have received {{business}}'s employee handbook and rules, or been told where to find them.",
        "I understand that it is my job to read them and ask about anything I don't understand, and that I am expected to follow them.",
        "I understand that the business may change its rules at any time, and that the handbook is not a contract and does not promise employment for any length of time.",
      ].join("\n\n"),
    },
  ];
}

/**
 * The confidentiality agreement worded for a 1099 contractor: the employees' one (`defaultStaffAgreement`) with "Contractor"
 * in place of "I", and nothing that treats them as an employee (the owner's attorney, 2026-12-24).
 */
function contractorConfidentiality(): string {
  return [
    `This agreement is between {{business}} ("the business") and {{name}} ("Contractor"), an independent contractor. Contractor will have access to confidential information while providing services for the business, and agrees to the following.`,
    `1. What is confidential. Confidential information includes anything about a client: their name, address, phone number, email, date of birth, appointments, payments, insurance, health history, treatment and notes, in any form (on screen, on paper, spoken or remembered). It also includes the business's records, passwords and security information. Client health information is protected by federal law (HIPAA) and by state law.`,
    `2. Minimum necessary. Contractor will look at, use and share only the information needed to provide services for the business. Contractor will not look up information about anyone out of curiosity, including family, friends, coworkers or public figures.`,
    `3. Clinical information. Contractor will not try to see SOAP notes, health history answers or other clinical details of clients Contractor does not serve. If Contractor sees them by accident, Contractor will not use or repeat them, and will tell the owner.`,
    `4. Sharing. Contractor will not share confidential information with anyone unless the services require it and the business's privacy rules allow it. This includes conversations, texts, phone photos, email and social media. Contractor will not discuss clients where others can overhear.`,
    `5. Security. Contractor will keep their sign-in, password, PIN and two-step code private and never let anyone else use their account. Contractor will lock or sign out when stepping away, keep devices with client information secure, and not copy client information to personal devices, personal email or outside apps.`,
    `6. Reporting. Contractor will tell the owner of {{business}} right away if Contractor sees, sends, loses or discloses client information by mistake, thinks someone else has, or thinks a device or password may have been lost or stolen.`,
    `7. Monitoring. Contractor understands that what they do in No SAS Business is recorded and may be reviewed at any time, and that they have no expectation of privacy in that use.`,
    `8. Consequences. Contractor understands that breaking this agreement can lead to the business ending its agreement with Contractor, and may lead to civil and criminal penalties under HIPAA and state law.`,
    `9. Afterward. Contractor's duty to keep information confidential continues after their work with {{business}} ends. Contractor will then return or destroy any client information they have and will no longer access the business's systems.`,
    `By signing, Contractor confirms that they have read and understood this agreement, have had the chance to ask questions, and agree to follow it.`,
  ].join("\n\n");
}

export interface HrVars {
  name: string;
  business: string;
  jobTitle: string;
  startDate: string;
  pay: string;
  state: string;
}

/** Fills in {{name}} and the other words. Unknown placeholders are left as they are. */
export function fillHrDoc(text: string, v: HrVars): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key: string) => ((HR_PLACEHOLDERS as readonly string[]).includes(key) ? (v[key as keyof HrVars] || "—") : all));
}

export interface HrPayRates {
  hourlyCents: number;
  salaryCents: number;
  perServiceCents: number;
  commissionBps: number;
}

const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** "$25.00 an hour and 40% commission". */
export function hrPayText(p: HrPayRates): string {
  const parts = [
    p.hourlyCents ? `${usd(p.hourlyCents)} an hour` : "",
    p.salaryCents ? `${usd(p.salaryCents)} a year` : "",
    p.perServiceCents ? `${usd(p.perServiceCents)} per service` : "",
    p.commissionBps ? `${p.commissionBps / 100}% commission on the services they provide` : "",
  ].filter(Boolean);
  if (!parts.length) return "as agreed";
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// ---- What the new hire fills in -----------------------------------------------------------------

export interface HrContact {
  legalName: string;
  otherLastNames: string;
  street: string;
  apt: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
  email: string;
  /** Employees only (I-9). */
  dateOfBirth: string;
  emergencyName: string;
  emergencyRelationship: string;
  emergencyPhone: string;
}

export const EMPTY_HR_CONTACT: HrContact = {
  legalName: "", otherLastNames: "", street: "", apt: "", city: "", state: "", zip: "", phone: "", email: "", dateOfBirth: "",
  emergencyName: "", emergencyRelationship: "", emergencyPhone: "",
};

/** The new hire's own federal W-4 (2020 or later form). */
export interface HrW4 {
  filingStatus: FilingStatus;
  multipleJobs: boolean;
  dependentsCents: number;
  otherIncomeCents: number;
  deductionsCents: number;
  extraCents: number;
  exempt: boolean;
}

export const EMPTY_HR_W4: HrW4 = { filingStatus: "single", multipleJobs: false, dependentsCents: 0, otherIncomeCents: 0, deductionsCents: 0, extraCents: 0, exempt: false };

export const toFederalW4 = (w: HrW4): FederalW4 => ({ form: "2020", allowances: 0, ...w });

export const I9_STATUSES = ["citizen", "national", "permanent_resident", "authorized"] as const;
export type I9Status = (typeof I9_STATUSES)[number];
export const I9_STATUS_LABELS: Record<I9Status, string> = {
  citizen: "1. A citizen of the United States",
  national: "2. A noncitizen national of the United States",
  permanent_resident: "3. A lawful permanent resident",
  authorized: "4. A noncitizen (other than 2 and 3) authorized to work",
};

/** Form I-9, Section 1: the employee's part. */
export interface HrI9Section1 {
  status: I9Status | "";
  /** USCIS number (A-Number), for a lawful permanent resident, or one way for a noncitizen authorized to work. */
  uscisNumber: string;
  /** Status 4: work authorization ends on this date, or "" with noEndDate. */
  workUntil: string;
  noEndDate: boolean;
  /** Status 4: which number they give. */
  numberKind: "" | "uscis" | "i94" | "passport";
  i94Number: string;
  passportNumber: string;
  passportCountry: string;
  /** A preparer or translator helped (Supplement A). */
  preparerUsed: boolean;
  preparerName: string;
  preparerAddress: string;
}

export const EMPTY_I9_SECTION1: HrI9Section1 = {
  status: "", uscisNumber: "", workUntil: "", noEndDate: false, numberKind: "", i94Number: "", passportNumber: "", passportCountry: "",
  preparerUsed: false, preparerName: "", preparerAddress: "",
};

export const W9_CLASSES = ["individual", "c_corp", "s_corp", "partnership", "trust", "llc", "other"] as const;
export type W9Class = (typeof W9_CLASSES)[number];
export const W9_CLASS_LABELS: Record<W9Class, string> = {
  individual: "Individual, sole proprietor or single-member LLC",
  c_corp: "C corporation",
  s_corp: "S corporation",
  partnership: "Partnership",
  trust: "Trust or estate",
  llc: "LLC (taxed as a C corp, S corp or partnership)",
  other: "Other",
};

/** Form W-9: the contractor's tax details. The tax number itself is kept apart (HrSubmit.taxId). */
export interface HrW9 {
  name: string;
  businessName: string;
  taxClass: W9Class | "";
  /** For an LLC: C, S or P. */
  llcClass: "" | "C" | "S" | "P";
  otherClass: string;
  taxIdKind: "ssn" | "ein";
  /** The IRS told them they're subject to backup withholding (they cross out item 2). */
  backupWithholding: boolean;
}

export const EMPTY_W9: HrW9 = { name: "", businessName: "", taxClass: "", llcClass: "", otherClass: "", taxIdKind: "ssn", backupWithholding: false };

/** How they're paid. The account numbers are kept apart (HrSubmit.routing and .account). */
export interface HrPayMethod {
  method: "direct_deposit" | "check";
  holder: string;
  accountType: "checking" | "savings";
}

/** Everything the new hire fills in, apart from the secret numbers. Kept encrypted. */
export interface HrAnswers {
  contact: HrContact;
  w4?: HrW4;
  stateW4?: StateW4;
  i9?: HrI9Section1;
  w9?: HrW9;
  pay: HrPayMethod;
  /** Licenses they listed (the copies are uploaded files). */
  licenseNumber: string;
  licenseState: string;
  /** Ids of the documents they agreed to. */
  agreed: string[];
}

export interface HrSignature {
  name: string;
  method: "typed" | "drawn";
  drawing?: string;
}

// ---- Checks ---------------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ZIP = /^\d{5}(-\d{4})?$/;
const PHONE = (s: string) => s.replace(/\D/g, "").length >= 10;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A 9-digit bank routing number with the right check digit (ABA). */
export function routingNumberOk(value: string): boolean {
  const d = value.replace(/\D/g, "");
  if (d.length !== 9 || /^0{9}$/.test(d)) return false;
  const n = [...d].map(Number);
  return (3 * (n[0]! + n[3]! + n[6]!) + 7 * (n[1]! + n[4]! + n[7]!) + (n[2]! + n[5]! + n[8]!)) % 10 === 0;
}

/** A bank account number: 4 to 17 digits. */
export const accountNumberOk = (value: string) => /^\d{4,17}$/.test(value.replace(/[\s-]/g, ""));

/** •••• and the last 4 digits. */
export const maskLast4 = (value: string) => (value ? `••••${value.slice(-4)}` : "");

export function hrContactProblems(c: HrContact, kind: HrKind, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  if (c.legalName.trim().length < 2) p.legalName = "Enter your full legal name.";
  if (!c.street.trim()) p.street = "Enter your street address.";
  if (!c.city.trim()) p.city = "Enter your city.";
  if (!/^[A-Z]{2}$/.test(c.state)) p.state = "Choose your state.";
  if (!ZIP.test(c.zip.trim())) p.zip = "Enter a 5-digit ZIP code.";
  if (!PHONE(c.phone)) p.phone = "Enter your phone number with the area code.";
  if (!EMAIL.test(c.email.trim())) p.email = "Enter your email address.";
  if (kind === "employee") {
    if (!DATE.test(c.dateOfBirth)) p.dateOfBirth = "Enter your date of birth.";
    else if (c.dateOfBirth >= today) p.dateOfBirth = "Enter your date of birth (in the past).";
  }
  if (!c.emergencyName.trim()) p.emergencyName = "Enter an emergency contact's name.";
  if (!PHONE(c.emergencyPhone)) p.emergencyPhone = "Enter your emergency contact's phone number with the area code.";
  for (const [k, v] of Object.entries(c)) if (typeof v === "string" && v.length > 300) p[k] = "Keep this under 300 characters.";
  return p;
}

export function hrW4Problems(w: HrW4): Record<string, string> {
  const p: Record<string, string> = {};
  if (!FILING_STATUSES.includes(w.filingStatus)) p.filingStatus = "Choose your filing status.";
  for (const k of ["dependentsCents", "otherIncomeCents", "deductionsCents", "extraCents"] as const) {
    if (!Number.isInteger(w[k]) || w[k] < 0 || w[k] > 10_000_000_00) p[k] = "Enter a dollar amount, or leave it empty.";
  }
  return p;
}

export function i9Section1Problems(s: HrI9Section1, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  if (!I9_STATUSES.includes(s.status as I9Status)) p.status = "Choose which one describes you.";
  const aNumber = (v: string) => /^A?\d{7,9}$/i.test(v.replace(/[\s-]/g, ""));
  if (s.status === "permanent_resident" && !aNumber(s.uscisNumber)) p.uscisNumber = "Enter your USCIS number (A-Number), 7 to 9 digits.";
  if (s.status === "authorized") {
    if (!s.noEndDate && (!DATE.test(s.workUntil) || s.workUntil < today)) p.workUntil = "Enter the date your work authorization ends, or check that it doesn't end.";
    if (!["uscis", "i94", "passport"].includes(s.numberKind)) p.numberKind = "Choose which number you'll give.";
    if (s.numberKind === "uscis" && !aNumber(s.uscisNumber)) p.uscisNumber = "Enter your USCIS number (A-Number), 7 to 9 digits.";
    if (s.numberKind === "i94" && !/^[A-Z0-9]{11}$/i.test(s.i94Number.replace(/\s/g, ""))) p.i94Number = "Enter your 11-character Form I-94 admission number.";
    if (s.numberKind === "passport") {
      if (!/^[A-Z0-9]{5,20}$/i.test(s.passportNumber.replace(/\s/g, ""))) p.passportNumber = "Enter your foreign passport number.";
      if (!s.passportCountry.trim()) p.passportCountry = "Enter the country that issued your passport.";
    }
  }
  if (s.preparerUsed) {
    if (!s.preparerName.trim()) p.preparerName = "Enter the preparer's or translator's name.";
    if (!s.preparerAddress.trim()) p.preparerAddress = "Enter the preparer's or translator's address.";
  }
  return p;
}

export function w9Problems(w: HrW9): Record<string, string> {
  const p: Record<string, string> = {};
  if (w.name.trim().length < 2) p.name = "Enter your name as shown on your income tax return.";
  if (!W9_CLASSES.includes(w.taxClass as W9Class)) p.taxClass = "Choose your federal tax classification.";
  if (w.taxClass === "llc" && !["C", "S", "P"].includes(w.llcClass)) p.llcClass = "Choose how your LLC is taxed.";
  if (w.taxClass === "other" && !w.otherClass.trim()) p.otherClass = "Say what kind of business it is.";
  if (w.taxClass && w.taxClass !== "individual" && w.taxIdKind !== "ein") p.taxIdKind = "A business that isn't a sole proprietor uses its EIN.";
  return p;
}

/** The whole packet, as sent by the new hire. Keys are "contact.legalName" and so on. */
export interface HrSubmit {
  answers: HrAnswers;
  /** Employee: their SSN. Contractor: their SSN or EIN (as the W-9 says). "" keeps the one already given. */
  taxId: string;
  routing: string;
  account: string;
  signature: HrSignature;
  /** Every form's "under penalties of perjury" statement. */
  attest: boolean;
}

export interface HrSubmitContext {
  kind: HrKind;
  today: string;
  /** The documents in the packet; each must be agreed to. */
  docIds: string[];
  /** A tax number / bank account is already on file (the link was sent again): blank keeps it. */
  hasTaxId: boolean;
  hasAccount: boolean;
  askLicense: boolean;
  /** The ids of files they uploaded so far, by kind. */
  files: { license: number; insurance: number };
  askInsurance: boolean;
}

const pre = (k: string, o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([a, b]) => [`${k}.${a}`, b]));

/** Every problem with what the new hire filled in, by field ("contact.zip", "taxId", ...). */
export function hrSubmitProblems(s: HrSubmit, ctx: HrSubmitContext, ssnOk: (v: string) => boolean, einOk: (v: string) => boolean): Record<string, string> {
  const a = s.answers;
  const p: Record<string, string> = { ...pre("contact", hrContactProblems(a.contact, ctx.kind, ctx.today)) };
  if (ctx.kind === "employee") {
    Object.assign(p, pre("w4", hrW4Problems(a.w4 ?? EMPTY_HR_W4)), pre("i9", i9Section1Problems(a.i9 ?? EMPTY_I9_SECTION1, ctx.today)));
    if (s.taxId ? !ssnOk(s.taxId) : !ctx.hasTaxId) p.taxId = "Enter your 9-digit Social Security number, like 123-45-6789.";
  } else {
    Object.assign(p, pre("w9", w9Problems(a.w9 ?? EMPTY_W9)));
    const ein = a.w9?.taxIdKind === "ein";
    if (s.taxId ? !(ein ? einOk(s.taxId) : ssnOk(s.taxId)) : !ctx.hasTaxId) p.taxId = ein ? "Enter your business's 9-digit EIN, like 12-3456789." : "Enter your 9-digit Social Security number, like 123-45-6789.";
  }
  if (a.pay.method === "direct_deposit") {
    if (a.pay.holder.trim().length < 2) p["pay.holder"] = "Enter the name on the bank account.";
    const keep = ctx.hasAccount && !s.routing && !s.account;
    if (!keep) {
      if (!routingNumberOk(s.routing)) p.routing = "Enter the 9-digit routing number from the bottom left of a check.";
      if (!accountNumberOk(s.account)) p.account = "Enter your account number (4 to 17 digits).";
    }
  }
  if (ctx.askLicense && !ctx.files.license) p.license = "Add a photo or PDF of your license or certification.";
  if (ctx.askInsurance && !ctx.files.insurance) p.insurance = "Add a photo or PDF of your liability insurance.";
  for (const id of ctx.docIds) if (!a.agreed.includes(id)) p[`doc.${id}`] = "Check the box to agree, after reading it.";
  if (!s.attest) p.attest = "Check the box to confirm that what you entered is true.";
  if (s.signature.name.trim().length < 2) p["signature.name"] = s.signature.method === "drawn" ? "Type your full name under your signature." : "Type your full name to sign.";
  if (s.signature.method === "drawn" && !(s.signature.drawing ?? "").startsWith("M")) p["signature.drawing"] = "Draw your signature in the box, or choose to type your name.";
  return p;
}

// ---- The owner's part ------------------------------------------------------------------------

export const I9_LIST_A = [
  "U.S. passport or passport card",
  "Permanent resident card (Form I-551)",
  "Foreign passport with Form I-551 stamp",
  "Employment authorization document (Form I-766)",
  "Foreign passport with Form I-94 (work authorized)",
  "Other List A document",
] as const;
export const I9_LIST_B = ["Driver's license", "State ID card", "School ID with a photo", "Voter registration card", "U.S. military card or draft record", "Other List B document"] as const;
export const I9_LIST_C = ["Social Security card (unrestricted)", "Birth certificate (U.S.)", "Certification of report of birth (Form FS-240, DS-1350 or FS-545)", "U.S. citizen ID card (Form I-197)", "Other List C document"] as const;

export interface I9Document {
  title: string;
  issuer: string;
  number: string;
  /** "" when it doesn't expire. */
  expires: string;
}

/** Form I-9, Section 2: the employer looks at the original documents in person. */
export interface HrI9Section2 {
  firstDay: string;
  list: "A" | "BC";
  docA: I9Document;
  docB: I9Document;
  docC: I9Document;
  examinerName: string;
  examinerTitle: string;
  notes: string;
  attest: boolean;
}

const NO_DOC: I9Document = { title: "", issuer: "", number: "", expires: "" };
export const EMPTY_I9_SECTION2: HrI9Section2 = { firstDay: "", list: "A", docA: NO_DOC, docB: NO_DOC, docC: NO_DOC, examinerName: "", examinerTitle: "", notes: "", attest: false };

export function i9Section2Problems(s: HrI9Section2, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  if (!DATE.test(s.firstDay)) p.firstDay = "Enter their first day of work for pay.";
  const doc = (k: "docA" | "docB" | "docC", label: string) => {
    const d = s[k];
    if (!d.title.trim()) p[`${k}.title`] = `Choose the ${label} document.`;
    if (!d.issuer.trim()) p[`${k}.issuer`] = "Enter who issued it.";
    if (!d.number.trim()) p[`${k}.number`] = "Enter the document number.";
    if (d.expires && (!DATE.test(d.expires) || d.expires < today)) p[`${k}.expires`] = "This document has expired. Ask for a current one.";
  };
  if (s.list === "A") doc("docA", "List A");
  else {
    doc("docB", "List B");
    doc("docC", "List C");
  }
  if (s.examinerName.trim().length < 2) p.examinerName = "Enter your name.";
  if (!s.examinerTitle.trim()) p.examinerTitle = "Enter your title (for example Owner).";
  if (!s.attest) p.attest = "Check the box to confirm you looked at the original documents.";
  return p;
}

const isWeekday = (d: string) => {
  const w = new Date(`${d}T00:00:00Z`).getUTCDay();
  return w !== 0 && w !== 6;
};
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * Federal holidays (5 U.S.C. 6103) as observed in a year: one on a Saturday is observed the Friday before,
 * one on a Sunday the Monday after (so New Year's Day can be observed on December 31 of the year before).
 */
export function federalHolidays(year: number): string[] {
  const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  /** The nth weekday (0 = Sunday) of a month; n = -1 for the last. */
  const nth = (y: number, m: number, weekday: number, n: number) => {
    if (n < 0) {
      const last = new Date(Date.UTC(y, m, 0));
      return iso(y, m, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
    }
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return iso(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
  };
  const observed = (y: number, m: number, d: number) => {
    const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return iso(y, m, d + (day === 6 ? -1 : day === 0 ? 1 : 0));
  };
  return [
    observed(year, 1, 1),
    nth(year, 1, 1, 3), // Martin Luther King Jr. Day
    nth(year, 2, 1, 3), // Washington's Birthday
    nth(year, 5, 1, -1), // Memorial Day
    observed(year, 6, 19), // Juneteenth
    observed(year, 7, 4),
    nth(year, 9, 1, 1), // Labor Day
    nth(year, 10, 1, 2), // Columbus Day
    observed(year, 11, 11), // Veterans Day
    nth(year, 11, 4, 4), // Thanksgiving
    observed(year, 12, 25),
    observed(year + 1, 1, 1), // observed on Dec 31 when Jan 1 is a Saturday
  ];
}

/** I-9 Section 2 is due by the end of the 3rd business day after the first day of work (weekdays that aren't federal holidays). */
export function i9Section2Due(firstDay: string): string {
  const year = Number(firstDay.slice(0, 4));
  const holidays = new Set([...federalHolidays(year), ...federalHolidays(year + 1)]);
  let d = firstDay;
  let left = 3;
  while (left > 0) {
    d = plusDays(d, 1);
    if (isWeekday(d) && !holidays.has(d)) left--;
  }
  return d;
}

/** The new-hire report is due this many days after the start date (20 by federal rule; the state's own when it asks sooner). */
export const newHireReportDue = (startDate: string, state?: string) => plusDays(startDate, (state && newHireRegistry(state)?.days) || NEW_HIRE_REPORT_DAYS);

export const HR_FILE_KINDS = ["license", "insurance", "id_document", "other"] as const;
export type HrFileKind = (typeof HR_FILE_KINDS)[number];
export const HR_FILE_LABELS: Record<HrFileKind, string> = {
  license: "License or certification",
  insurance: "Liability insurance",
  id_document: "I-9 document copy",
  other: "Other",
};

/** "expired", "soon" (within HR_EXPIRING_DAYS) or null. */
export function expiryState(expiresOn: string | null, today: string): "expired" | "soon" | null {
  if (!expiresOn) return null;
  if (expiresOn < today) return "expired";
  return expiresOn <= plusDays(today, HR_EXPIRING_DAYS) ? "soon" : null;
}

export const HR_STATUSES = ["sent", "submitted", "approved", "cancelled"] as const;
export type HrStatus = (typeof HR_STATUSES)[number];
export const HR_STATUS_LABELS: Record<HrStatus, string> = { sent: "Waiting for them", submitted: "Ready for you to review", approved: "Done", cancelled: "Cancelled" };

/** What's still to do on a packet, for the owner, in order. */
export function hrToDo(p: { kind: HrKind; status: HrStatus; i9Done: boolean; reportedOn: string | null; inPayroll: boolean }): string[] {
  if (p.status === "cancelled") return [];
  if (p.status === "sent") return ["Waiting for them to fill in and sign their packet."];
  const t: string[] = [];
  if (p.kind === "employee" && !p.i9Done) t.push("Finish Form I-9, Section 2 (look at their original documents).");
  if (p.kind === "employee" && !p.reportedOn) t.push("Report them to your state's new-hire registry.");
  if (!p.inPayroll) t.push("Add them to payroll.");
  return t;
}

