/**
 * Whether the client was emailed when the business booked, moved or cancelled a visit in the app (owner,
 * 2026-12-21: "make sure it never happens again"), and the plain words shown after saving.
 */
export type VisitEmailResult = { emailed: true; to: "client" } | { emailed: false; reason: "unchecked" | "past" | "no_email" | "email_not_set_up" | "failed" };

export function visitEmailNote(r: VisitEmailResult | null | undefined): string {
  if (!r) return "";
  if (r.emailed) return "The client was emailed.";
  return {
    unchecked: "The client wasn't emailed (you unchecked it).",
    past: "The client wasn't emailed: the visit is in the past.",
    no_email: "The client wasn't emailed: there's no email address on their page. Add one, or call or text them.",
    email_not_set_up: "The client wasn't emailed: this business's email isn't set up (More, Email and reminders). Call or text them.",
    failed: "The client's email could not be sent. Check More, Email and reminders, and call or text them.",
  }[r.reason];
}

/** The same for the person who booked or cancelled it themselves. */
export function ownEmailNote(r: VisitEmailResult | null | undefined): string {
  if (!r) return "";
  if (r.emailed) return "We emailed you about it.";
  if (r.reason === "no_email") return "We didn't email you: there's no email address on your record.";
  return "We couldn't email you about it, so please make a note.";
}
