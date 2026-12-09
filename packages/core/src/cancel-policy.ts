import { CLIENT_CHANGE_HOURS } from "./booking.js";
import { formatCents } from "./pos.js";

/**
 * A business's cancellation policy, written once from its fee settings plus the
 * owner's own words, and shown everywhere a client books or changes a visit:
 * the booking page (agreed to before booking), the business page, the
 * cancel-or-change page, the website, and confirmation and reminder emails.
 */
export interface CancelPolicyInput {
  /** Cancelling closer than this many hours before the visit is late. */
  lateHours: number;
  lateFeeCents: number;
  noShowFeeCents: number;
  /** The owner's own words, added after the standard lines (optional). */
  note?: string | null;
}

/** The longest note the owner can add, in characters. */
export const CANCEL_POLICY_NOTE_MAX = 1000;

function hours(n: number): string {
  return n === 1 ? "1 hour" : `${n} hours`;
}

/** The policy as short sentences, in order. Always at least one. */
export function cancelPolicyLines(p: CancelPolicyInput): string[] {
  const late = p.lateHours === 1 ? "1 hour's" : `${p.lateHours} hours'`;
  const lines = [`Please give at least ${late} notice to cancel or change your appointment.`];
  if (p.lateFeeCents > 0) lines.push(`Cancelling with less than ${late} notice has a ${formatCents(p.lateFeeCents)} fee.`);
  if (p.noShowFeeCents > 0) lines.push(`Missing your appointment without notice has a ${formatCents(p.noShowFeeCents)} fee.`);
  lines.push(`You can cancel or change online, with the link in your confirmation email, until ${hours(CLIENT_CHANGE_HOURS)} before your appointment.`);
  const note = p.note?.trim();
  if (note) lines.push(note);
  return lines;
}

/** The policy as one paragraph of plain text (for emails). */
export function cancelPolicyText(p: CancelPolicyInput): string {
  return cancelPolicyLines(p).join(" ");
}
