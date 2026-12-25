/**
 * Job offers (owner, 2026-12-25: "an ability to send prospective employees offers for employment").
 *
 * The owner makes an offer (the job, pay, start date, a reply-by date, and any schedule, benefits, conditions,
 * note or PDF); the person opens a private link on their phone and accepts it with a signature, declines it or
 * asks a question. The owner can answer, change the offer and send it again. Once accepted, the new-hire packet
 * starts already filled in from it.
 *
 * A contractor's offer never says anything that treats them as an employee: no hours, benefits or supervisor.
 */
import { fillHrDoc, hrDocTemplates, hrPayText, type HrDocKind, type HrKind, type HrPayRates, type HrSignature } from "./hr.js";
import { payrollState } from "./payroll-states.js";

export const HR_OFFER_STATUSES = ["sent", "accepted", "declined", "withdrawn"] as const;
export type HrOfferStatus = (typeof HR_OFFER_STATUSES)[number];

/** Days from today the reply-by date starts at. */
export const HR_OFFER_REPLY_DAYS = 7;
/** The furthest ahead a reply-by date can be. */
export const HR_OFFER_MAX_REPLY_DAYS = 90;
/** Days the link still opens their copy after they accept or decline. */
export const HR_OFFER_COPY_DAYS = 30;

/** The extra parts of an offer. All optional, and encrypted. */
export interface HrOfferDetails {
  /** Employee: hours and usual days. Contractor: when the work is. */
  schedule: string;
  location: string;
  /** Employees only. */
  reportsTo: string;
  /** Employees only. */
  benefits: string;
  conditions: string;
  /** A personal note, shown first. */
  note: string;
}
export const EMPTY_HR_OFFER_DETAILS: HrOfferDetails = { schedule: "", location: "", reportsTo: "", benefits: "", conditions: "", note: "" };

/** What each part is called, for an employee or a contractor. null: not part of that kind of offer. */
export const HR_OFFER_LABELS: Record<HrKind, Record<keyof HrOfferDetails, string | null>> = {
  employee: { schedule: "Schedule", location: "Where you'll work", reportsTo: "Who you'll report to", benefits: "Benefits and extras", conditions: "This offer depends on", note: "A note for you" },
  contractor: { schedule: "When the work is", location: "Where the work is", reportsTo: null, benefits: null, conditions: "This offer depends on", note: "A note for you" },
};

/** Leaves out what doesn't belong in a contractor's offer. */
export function cleanOfferDetails(kind: HrKind, d: HrOfferDetails): HrOfferDetails {
  const out = { ...EMPTY_HR_OFFER_DETAILS };
  for (const k of Object.keys(out) as Array<keyof HrOfferDetails>) if (HR_OFFER_LABELS[kind][k]) out[k] = d[k].trim();
  return out;
}

export interface HrOfferTerms extends HrPayRates {
  kind: HrKind;
  name: string;
  jobTitle: string;
  startDate: string;
  workState: string;
}

/** "January 5, 2027", for letters. */
export const hrLetterDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** The offer's rows: the job, pay, start date and the parts that were filled in (not the note, which goes on top). */
export function hrOfferRows(t: HrOfferTerms, d: HrOfferDetails): Array<[string, string]> {
  const labels = HR_OFFER_LABELS[t.kind];
  const rows: Array<[string, string]> = [
    [t.kind === "employee" ? "Job" : "Work", t.jobTitle],
    ["Pay", hrPayText(t)],
    ["Start date", hrLetterDate(t.startDate)],
  ];
  for (const k of ["schedule", "location", "reportsTo", "benefits", "conditions"] as const) if (labels[k] && d[k]) rows.push([labels[k], d[k]]);
  return rows;
}

/** Which of the business's documents has the letter's wording. */
export const offerDocKind = (kind: HrKind): HrDocKind => (kind === "employee" ? "offer_letter" : "contractor_offer");
/** Offers are signed on their own, so these never go in the packet of someone who accepted one. */
export const isOfferDoc = (kind: HrDocKind) => kind === "offer_letter" || kind === "contractor_offer";

/** The letter for this person, from the business's wording (or the app's, if theirs was removed). */
export function hrOfferLetter(body: string | null | undefined, t: HrOfferTerms, business: string): string {
  const words = body || hrDocTemplates(business).find((x) => x.kind === offerDocKind(t.kind))!.body;
  return fillHrDoc(words, { name: t.name, business, jobTitle: t.jobTitle, startDate: hrLetterDate(t.startDate), pay: hrPayText(t), state: payrollState(t.workState)?.name ?? t.workState });
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** What's missing or wrong in an offer, by field. */
export function hrOfferProblems(o: HrOfferTerms & { email: string; replyBy: string }, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  if (!o.name.trim()) p.name = "Enter their name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email.trim())) p.email = "Enter their email address.";
  if (!o.jobTitle.trim()) p.jobTitle = o.kind === "employee" ? "Enter the job title." : "Enter the kind of work.";
  if (!payrollState(o.workState)) p.workState = "Choose the state they'll work in.";
  if (!o.hourlyCents && !o.salaryCents && !o.perServiceCents && !o.commissionBps) p.pay = "Enter what the offer pays.";
  if (!DATE.test(o.startDate)) p.startDate = "Choose the start date.";
  else if (o.startDate < today) p.startDate = "Choose a start date that hasn't passed.";
  if (!DATE.test(o.replyBy)) p.replyBy = "Choose the date to answer by.";
  else if (o.replyBy < today) p.replyBy = "Choose an answer-by date that hasn't passed.";
  else if (o.replyBy > plusDays(today, HR_OFFER_MAX_REPLY_DAYS)) p.replyBy = `Choose a date within ${HR_OFFER_MAX_REPLY_DAYS} days.`;
  else if (!p.startDate && o.replyBy > o.startDate) p.replyBy = "Choose a date on or before the start date.";
  return p;
}

/** What's wrong with an acceptance, by field. */
export function hrOfferAcceptProblems(s: { signature: HrSignature; agree: boolean }): Record<string, string> {
  const p: Record<string, string> = {};
  if (!s.agree) p.agree = "Check the box to accept the offer.";
  if (s.signature.name.trim().length < 2) p["signature.name"] = s.signature.method === "drawn" ? "Type your full name under your signature." : "Type your full name to sign.";
  if (s.signature.method === "drawn" && !(s.signature.drawing ?? "").startsWith("M")) p["signature.drawing"] = "Draw your signature in the box, or choose to type your name.";
  return p;
}

export type HrOfferState = "waiting" | "question" | "expired" | "accepted" | "paperwork" | "declined" | "withdrawn";
export const HR_OFFER_STATE_LABELS: Record<HrOfferState, string> = {
  waiting: "Waiting for their answer",
  question: "They asked a question",
  expired: "No answer in time",
  accepted: "Accepted",
  paperwork: "Accepted, paperwork started",
  declined: "Declined",
  withdrawn: "Closed",
};

/** Where an offer stands. A question counts until it's answered, even past the reply-by date. */
export function hrOfferState(o: { status: HrOfferStatus; replyBy: string; question: boolean; hasPacket: boolean }, today: string): HrOfferState {
  if (o.status === "accepted") return o.hasPacket ? "paperwork" : "accepted";
  if (o.status !== "sent") return o.status;
  if (o.question) return "question";
  return o.replyBy < today ? "expired" : "waiting";
}
