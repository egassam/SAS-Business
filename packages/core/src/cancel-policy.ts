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
  /** A late cancellation costs the full price of the appointment (instead of lateFeeCents). */
  lateFullPrice?: boolean;
  noShowFeeCents: number;
  /** A no-show costs the full price of the appointment (instead of noShowFeeCents). */
  noShowFullPrice?: boolean;
  /** The owner's own words, added after the standard lines (optional). */
  note?: string | null;
  /** Some services take a deposit when booked online (owner, 2026-12-14). */
  deposits?: boolean;
}

/** The longest note the owner can add, in characters. */
export const CANCEL_POLICY_NOTE_MAX = 1000;

function hours(n: number): string {
  return n === 1 ? "1 hour" : `${n} hours`;
}

/** The policy as short sentences, in order. Always at least one. */
export function cancelPolicyLines(p: CancelPolicyInput): string[] {
  const late = p.lateHours === 1 ? "1 hour's" : `${p.lateHours} hours'`;
  const lines = [`Please give more than ${late} notice to cancel or change your appointment.`];
  if (p.lateFullPrice) lines.push(`Cancelling with ${late} notice or less is charged the full price of your appointment, unless the time can be filled by another client.`);
  else if (p.lateFeeCents > 0) lines.push(`Cancelling with ${late} notice or less has a ${formatCents(p.lateFeeCents)} fee.`);
  if (p.noShowFullPrice) lines.push("Missing your appointment without notice is charged the full price of your appointment.");
  else if (p.noShowFeeCents > 0) lines.push(`Missing your appointment without notice has a ${formatCents(p.noShowFeeCents)} fee.`);
  if (p.lateFullPrice || p.lateFeeCents > 0 || p.noShowFullPrice || p.noShowFeeCents > 0) {
    lines.push("An unpaid cancellation or no-show charge must be paid before you can book again.");
  }
  if (p.deposits) {
    lines.push(`Some services need a deposit when you book online. It comes off the price at your visit. It is refunded to your card if you cancel with more than ${late} notice, and kept for a later cancellation or a no-show.`);
  }
  lines.push(`You can cancel or change online, with the link in your confirmation email, until ${hours(CLIENT_CHANGE_HOURS)} before your appointment. After that, you must contact us.`);
  const note = p.note?.trim();
  if (note) lines.push(note);
  return lines;
}

/** The policy as one paragraph of plain text (for emails). */
export function cancelPolicyText(p: CancelPolicyInput): string {
  return cancelPolicyLines(p).join(" ");
}
