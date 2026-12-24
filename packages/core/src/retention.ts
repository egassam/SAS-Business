/**
 * Customer retention: who is due for a visit, when to suggest the next one, and a few
 * plain numbers. Works on dates only (YYYY-MM-DD in the business's time zone); the
 * caller gathers each client's visits and bookings.
 */
import { fromDay, toDay } from "./recurrence.js";

export const RETENTION = {
  /** For someone who has come in once: check in this many days after. */
  firstVisitGapDays: 30,
  /** A usual gap is kept between these. */
  minGapDays: 7,
  maxGapDays: 180,
  /** Shown as "due" this many days before their usual time. */
  dueSoonDays: 7,
  /** Not in for this long: left to "we miss you" emails instead of the list. */
  lapsedAfterDays: 365,
  /** "Skip for now" hides someone for this long. */
  snoozeDays: 30,
  /** The numbers look back this far. */
  periodDays: 90,
  /** A new client has had this long to come back before they count in "came back". */
  comeBackDays: 30,
} as const;

export interface ClientHistory {
  /** Days the client came in: past booked visits (not no-shows) and checkouts. Any order; repeats are fine. */
  visits: string[];
  /** Booked visits, past and future: the day of each, and the day it was booked. */
  bookings: Array<{ date: string; bookedOn: string }>;
  snoozeUntil?: string | null;
  /** The owner said not to suggest this client. */
  off?: boolean;
}

export type RetentionState = "booked" | "not_due" | "due" | "late" | "lapsed" | "never" | "snoozed" | "off";

export interface RetentionStatus {
  state: RetentionState;
  lastVisit: string | null;
  nextVisit: string | null;
  /** How often they usually come, from their visits (null until they have two). */
  usualGapDays: number | null;
  dueDate: string | null;
  /** Days past the due date; negative means due in that many days. */
  daysLate: number | null;
}

const uniqueDays = (dates: string[]) => [...new Set(dates.map(toDay))].sort((a, b) => a - b);

/** How many days usually pass between visits: the middle gap, so one long break doesn't skew it. */
export function usualGapDays(visits: string[]): number | null {
  const days = uniqueDays(visits);
  if (days.length < 2) return null;
  const gaps = days.slice(1).map((d, i) => d - days[i]!).sort((a, b) => a - b);
  const mid = gaps.length / 2;
  const median = gaps.length % 2 ? gaps[Math.floor(mid)]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
  return Math.min(RETENTION.maxGapDays, Math.max(RETENTION.minGapDays, Math.round(median)));
}

export function retentionStatus(h: ClientHistory, today: string): RetentionStatus {
  const t = toDay(today);
  const days = uniqueDays(h.visits).filter((d) => d <= t);
  const visited = new Set(days);
  const last = days.length ? days[days.length - 1]! : null;
  const next = uniqueDays(h.bookings.map((b) => b.date)).find((d) => d >= t && !visited.has(d)) ?? null;
  const usual = usualGapDays(days.map(fromDay));
  const due = last === null ? null : last + (usual ?? RETENTION.firstVisitGapDays);
  const base = {
    lastVisit: last === null ? null : fromDay(last),
    nextVisit: next === null ? null : fromDay(next),
    usualGapDays: usual,
    dueDate: due === null ? null : fromDay(due),
    daysLate: due === null ? null : t - due,
  };
  const state: RetentionState = h.off
    ? "off"
    : next !== null
      ? "booked"
      : last === null
        ? "never"
        : t - last > RETENTION.lapsedAfterDays
          ? "lapsed"
          : h.snoozeUntil && toDay(h.snoozeUntil) > t
            ? "snoozed"
            : t - due! > 0
              ? "late"
              : t - due! >= -RETENTION.dueSoonDays
                ? "due"
                : "not_due";
  return { state, ...base };
}

/** Someone to reach out to now. */
export const needsFollowUp = (s: RetentionStatus) => s.state === "due" || s.state === "late";

/**
 * The day to suggest for their next visit, booked at checkout: their usual gap (or 4
 * weeks), rounded to whole weeks so it lands on the same weekday.
 */
export function suggestedNextVisit(h: ClientHistory, visitDate: string): string {
  const gap = usualGapDays(h.visits) ?? 28;
  return fromDay(toDay(visitDate) + Math.max(1, Math.round(gap / 7)) * 7);
}

export interface RetentionNumbers {
  periodDays: number;
  /** Came in during the period. */
  activeClients: number;
  /** Visits in the period where the next visit was already booked by the end of that day. */
  visits: number;
  rebooked: number;
  /** First visit 30 to 120 days ago; how many have come in again since. */
  newClients: number;
  cameBack: number;
  due: number;
  late: number;
}

export function retentionNumbers(histories: ClientHistory[], today: string): RetentionNumbers {
  const t = toDay(today);
  const from = t - RETENTION.periodDays;
  const n: RetentionNumbers = { periodDays: RETENTION.periodDays, activeClients: 0, visits: 0, rebooked: 0, newClients: 0, cameBack: 0, due: 0, late: 0 };
  for (const h of histories) {
    const days = uniqueDays(h.visits).filter((d) => d <= t);
    const bookings = h.bookings.map((b) => ({ date: toDay(b.date), bookedOn: toDay(b.bookedOn) }));
    const recent = days.filter((d) => d >= from && d < t);
    if (days.some((d) => d >= from)) n.activeClients++;
    for (const v of recent) {
      n.visits++;
      if (bookings.some((b) => b.date > v && b.bookedOn <= v)) n.rebooked++;
    }
    const first = days[0];
    if (first !== undefined && first >= from - RETENTION.comeBackDays && first < t - RETENTION.comeBackDays) {
      n.newClients++;
      if (days.length > 1) n.cameBack++;
    }
    const s = retentionStatus(h, today);
    if (s.state === "due") n.due++;
    if (s.state === "late") n.late++;
  }
  return n;
}

/** A whole percent, or null with nothing to measure. */
export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);

// ---- Part 2: birthdays, automatic emails, rewards -----------------------------------

/** A birthday as "MM-DD" (month and day only), from "MM-DD", "M/D" or a full "YYYY-MM-DD". Null if it isn't a real day. */
export function parseBirthday(input: string): string | null {
  const s = input.trim();
  const m = /^(?:\d{4}-)?(\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (!days || day < 1 || day > days) return null;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Is today their birthday? A February 29 birthday is on February 28 in other years. */
export function isBirthday(birthday: string, today: string): boolean {
  const md = today.slice(5);
  return birthday === md || (birthday === "02-29" && md === "02-28" && !isLeap(Number(today.slice(0, 4))));
}

/** "March 14" for a "03-14" birthday. */
export function birthdayText(birthday: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(new Date(`2000-${birthday}T00:00:00Z`));
}

export const AUTO_EMAIL_KINDS = ["miss_you", "first_visit", "birthday", "review"] as const;
export type AutoEmailKind = (typeof AUTO_EMAIL_KINDS)[number];

export interface AutoEmailSetting {
  kind: AutoEmailKind;
  enabled: boolean;
  /** miss_you: days past their usual time; first_visit: days after the visit; birthday: unused. */
  days: number;
  subject: string;
  body: string;
  buttonText: string;
  buttonUrl: string;
}

export const AUTO_EMAIL_INFO: Record<AutoEmailKind, { title: string; when: string; daysLabel: string | null; dayChoices: number[] }> = {
  miss_you: { title: "We miss you", when: "When a client is past their usual time and hasn't booked.", daysLabel: "Days past their usual time", dayChoices: [0, 3, 7, 14, 21, 30] },
  first_visit: { title: "Thanks for your first visit", when: "A few days after a new client's first visit.", daysLabel: "Days after the first visit", dayChoices: [1, 2, 3, 5, 7] },
  birthday: { title: "Happy birthday", when: "On the client's birthday (from their intake form, or added on their page).", daysLabel: null, dayChoices: [0] },
  review: {
    title: "Ask for a review",
    when: "The day after a visit, at most once every 6 months per client. Skipped after a no-show or late cancel, while they owe money, when you've ticked Don't ask on their page, or right after the first-visit thank-you.",
    daysLabel: null,
    dayChoices: [1],
  },
};

/** The wording an automatic email starts with. {first name} and {business} are filled in. */
export function autoEmailDefaults(kind: AutoEmailKind, business: string, thing = "visit"): Omit<AutoEmailSetting, "buttonUrl" | "enabled"> {
  switch (kind) {
    case "miss_you":
      return {
        kind, days: 7, subject: "We miss you, {first name}!",
        body: `Hi {first name},\n\nIt's been a little while since your last ${thing}, and we'd love to see you again. Booking takes just a minute.\n\nSee you soon,\n{business}`,
        buttonText: "Book a visit",
      };
    case "first_visit":
      return {
        kind, days: 2, subject: `Thank you for coming in, {first name}`,
        body: `Hi {first name},\n\nThank you for choosing ${business}! We hope you enjoyed your first ${thing}.\n\nWhenever you're ready for the next one, we'd love to see you again.`,
        buttonText: "Book your next visit",
      };
    case "birthday":
      return {
        kind, days: 0, subject: "Happy birthday, {first name}!",
        body: `Hi {first name},\n\nHappy birthday from all of us at ${business}! We hope your day is wonderful.\n\nTreat yourself: we'd love to see you this month.`,
        buttonText: "Book a birthday treat",
      };
    case "review":
      return {
        kind, days: 1, subject: `How was your ${thing}, {first name}?`,
        body: `Hi {first name},\n\nThank you for coming in to ${business}. If you have a minute, a short review helps other people find us, and we read every one.\n\nSomething not right? Just reply to this email and let us know.`,
        buttonText: "Leave a review",
      };
  }
}

// ---- Review requests (owner, 2026-12-20) ----------------------------------------------------
/** A client is asked at most once in this many days. */
export const REVIEW_REQUEST_EVERY_DAYS = 182;
/** Not sent if the first-visit thank-you went out this many days before (or less). */
export const REVIEW_AFTER_THANK_YOU_DAYS = 3;
/** Sent the day after a visit; a sender that was down catches up for this many days more. */
export const REVIEW_CATCH_UP_DAYS = 2;

export interface ReviewRequestFacts {
  /** Their latest visit on or before today. */
  lastVisit: string | null;
  /** Their latest no-show or late cancel on or before today. */
  lastMissed: string | null;
  owesMoney: boolean;
  /** Staff ticked "Don't ask this client for reviews". */
  off: boolean;
  /** When they were last asked (sent), automatically or by hand. */
  lastAsked: string | null;
  /** When the first-visit thank-you was sent to them. */
  thankYouSent: string | null;
}

/** Why a client isn't asked by hand right now (plain words), or null when they can be. Cooldown not included. */
export function reviewRequestBlocked(f: Pick<ReviewRequestFacts, "lastVisit" | "lastMissed" | "owesMoney" | "off">): string | null {
  if (f.off) return "This client is marked Don't ask for reviews.";
  if (!f.lastVisit) return "This client hasn't had a visit yet.";
  if (f.lastMissed && f.lastMissed >= f.lastVisit) return "Their latest appointment was a no-show or late cancel.";
  if (f.owesMoney) return "This client owes money right now.";
  return null;
}

/** The visit an automatic review request is due for today (its date), or null. */
export function reviewRequestDue(f: ReviewRequestFacts, today: string): string | null {
  const t = toDay(today);
  if (!f.lastVisit || reviewRequestBlocked(f)) return null;
  const since = t - toDay(f.lastVisit);
  if (since < 1 || since > 1 + REVIEW_CATCH_UP_DAYS) return null;
  if (f.lastAsked && t - toDay(f.lastAsked) < REVIEW_REQUEST_EVERY_DAYS) return null;
  if (f.thankYouSent && t - toDay(f.thankYouSent) <= REVIEW_AFTER_THANK_YOU_DAYS) return null;
  return f.lastVisit;
}

/** Someone more than this far past the send day isn't emailed when the email is first turned on. */
export const AUTO_EMAIL_CATCH_UP_DAYS = 14;

/**
 * Whether an automatic email is due for a client today, and for which occasion (each
 * occasion is emailed once): their last visit for "we miss you", "first" for the first
 * visit thank-you, the year for a birthday. Consent and an email address are checked
 * by the caller.
 */
export function autoEmailDue(kind: AutoEmailKind, days: number, h: ClientHistory & { birthday?: string | null }, today: string): string | null {
  const t = toDay(today);
  // Review requests need more than the visit history: see reviewRequestDue.
  if (kind === "review") return null;
  if (kind === "birthday") return h.birthday && isBirthday(h.birthday, today) ? today.slice(0, 4) : null;
  const s = retentionStatus(h, today);
  if (s.state === "off") return null;
  if (kind === "miss_you") {
    if (s.state !== "late" || s.daysLate! < Math.max(1, days) || s.daysLate! > Math.max(1, days) + AUTO_EMAIL_CATCH_UP_DAYS) return null;
    return s.lastVisit;
  }
  const visits = uniqueDays(h.visits).filter((d) => d <= t);
  if (visits.length !== 1) return null;
  const since = t - visits[0]!;
  return since >= days && since <= days + AUTO_EMAIL_CATCH_UP_DAYS ? "first" : null;
}

export interface RewardSettings {
  /** Every this many visits earns loyaltyCreditCents; null for off. */
  loyaltyVisits: number | null;
  loyaltyCreditCents: number | null;
  /** Credit for the client who referred someone, at that person's first visit; null for off. */
  referralCreditCents: number | null;
}

/** A loyalty reward is earned on every Nth visit. */
export const loyaltyEarned = (visitNumber: number, every: number | null) => !!every && visitNumber > 0 && visitNumber % every === 0;

export function rewardProblem(r: RewardSettings): string | null {
  if ((r.loyaltyVisits === null) !== (r.loyaltyCreditCents === null)) return "Choose both how many visits and the reward amount, or turn the loyalty reward off.";
  if (r.loyaltyVisits !== null && (r.loyaltyVisits < 2 || r.loyaltyVisits > 50)) return "Choose 2 to 50 visits.";
  for (const c of [r.loyaltyCreditCents, r.referralCreditCents]) if (c !== null && (c < 1 || c > 100000)) return "Rewards can be $0.01 to $1,000.";
  return null;
}

/** What one visit is called for each kind of business, for ready-written wording. */
export const VISIT_WORD: Record<string, string> = { massage: "massage", medical: "visit", wellness: "session", salon: "appointment", studio: "lesson", lessons: "lesson", beauty: "appointment", restaurant: "meal" };
