/** Workouts, part 4 (owner, 2026-12-22): the weekly check-in, and who's slipping away. */
import { fromDay, toDay } from "./recurrence.js";

export const CHECKIN_QUESTIONS = ["week", "energy", "sleep"] as const;
export type CheckinQuestion = (typeof CHECKIN_QUESTIONS)[number];
export const CHECKIN_LABELS: Record<CheckinQuestion, string> = { week: "How did your workouts go?", energy: "How is your energy?", sleep: "How are you sleeping?" };
export const CHECKIN_SHORT: Record<CheckinQuestion, string> = { week: "Workouts", energy: "Energy", sleep: "Sleep" };
/** The answers, 1 to 5. */
export const CHECKIN_ANSWERS = ["Rough", "Not great", "OK", "Good", "Great"] as const;
export type Checkin = Record<CheckinQuestion, number> & { note: string };
export const checkinText = (c: Checkin): string => CHECKIN_QUESTIONS.map((q) => `${CHECKIN_SHORT[q]}: ${CHECKIN_ANSWERS[c[q] - 1]}`).join(", ");

/** The Monday a day's week starts on. */
export const weekOf = (day: string): string => {
  const d = toDay(day);
  return fromDay(d - ((d + 3) % 7));
};

// ---- Slipping away ---------------------------------------------------------------------------
export const SLIP_WINDOW_DAYS = 30;
const SKIPPED_DAYS = 14;
export interface SlipFacts {
  today: string;
  /** Days since a member last came in; null for someone who isn't a member. */
  away: number | null;
  /** The business's own number of days for "hasn't come in for a while". */
  awayLimit: number;
  /** Visits and classes cancelled or missed in the last 30 days. */
  missed: number;
  /** Their last logged workout, or when their program started if that's later. Null: neither. */
  lastWorkout: string | null;
  /** The week of their last weekly check-in, if they ever did one. */
  lastCheckin: string | null;
}
/** Why someone may be slipping away, in words; none when they're fine. No health details. */
export function slipReasons(f: SlipFacts): string[] {
  const out: string[] = [];
  const t = toDay(f.today);
  if (f.away !== null && f.away >= f.awayLimit) out.push(`Hasn't come in for ${f.away} days`);
  if (f.missed >= 2) out.push(`Cancelled or missed ${f.missed} visits in the last ${SLIP_WINDOW_DAYS} days`);
  const skipped = f.lastWorkout ? t - toDay(f.lastWorkout) : 0;
  if (skipped >= SKIPPED_DAYS) out.push(`No workout logged for ${skipped} days`);
  // Two whole weeks missed: this week isn't over yet.
  const weeks = f.lastCheckin ? (toDay(weekOf(f.today)) - toDay(f.lastCheckin)) / 7 : 0;
  if (weeks >= 3) out.push(`No weekly check-in for ${weeks - 1} weeks`);
  return out;
}
/** The message, ready to send or change. Nothing about workouts or health: an email or text isn't private. */
export const slipMessage = (first: string, from: string, business: string): string =>
  `Hi ${first},\n\nIt's ${from} from ${business}. I haven't seen you in a little while and wanted to say hello. Is there anything I can do to make it easier to come in? Reply any time and we'll find a day that works.\n\n${from}`;
