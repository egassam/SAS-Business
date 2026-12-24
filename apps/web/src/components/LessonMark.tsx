import { useState, type FormEvent } from "react";
import { LESSON_ATTENDANCE, MISSED_CHOICES, attendanceText, formatCents, type LessonAttendance, type MissedChoice } from "@sas/core";
import { ApiError } from "../lib/api";
import { lessons, type LessonDetail } from "../lib/lessons";
import { Alert } from "./Alert";

/**
 * Came, came late or missed (owner, 2026-12-24). For a missed lesson the teacher picks each time: charge it, don't
 * charge, or owe a make-up. Used on the lesson's own page and in the schedule.
 */
export function LessonMark(props: {
  businessId: string;
  visit: { appointmentId: string; date: string; clientName: string };
  attendance: LessonAttendance | null;
  missedChoice: MissedChoice | null;
  madeUp?: boolean;
  onMarked: (lesson: LessonDetail, text: string) => void;
}) {
  const { visit } = props;
  const [missing, setMissing] = useState(false);
  const [choice, setChoice] = useState<MissedChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choiceError, setChoiceError] = useState(false);
  const first = visit.clientName.split(" ")[0]!;

  async function mark(attendance: LessonAttendance | null, missed?: MissedChoice) {
    setBusy(true);
    setError(null);
    try {
      const r = await lessons.mark(props.businessId, visit, attendance, missed);
      setMissing(false);
      const text =
        attendance === null ? "Attendance taken off."
        : attendance !== "missed" ? `Saved: ${first} came${attendance === "late" ? " late" : ""}.`
        : missed === "makeup" ? `Saved: missed. You owe ${first} a make-up lesson.`
        : missed === "charge" ? `Saved: missed. ${r.feeCents ? `${formatCents(r.feeCents)} is owed.` : "Nothing more is owed: it was already paid, or has no price."}`
        : "Saved: missed, not charged.";
      props.onMarked(r.lesson, r.depositRefundFailed ? `${text} The online deposit couldn't be refunded: refund it in Stripe.` : text);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }
  function saveMissed(e: FormEvent) {
    e.preventDefault();
    setChoiceError(!choice);
    if (choice) void mark("missed", choice);
  }

  return (
    <div className="stack" role="group" aria-label={`Attendance for ${visit.clientName}`}>
      <p style={{ margin: 0 }}>
        <strong>Attendance: </strong>
        {attendanceText(props.attendance, props.missedChoice, !!props.madeUp)}
      </p>
      <div className="row">
        {LESSON_ATTENDANCE.map((a) => (
          <button
            key={a.id}
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            aria-pressed={a.id === "missed" ? missing || (props.attendance === "missed" && !missing) : props.attendance === a.id && !missing}
            onClick={() => {
              if (a.id !== "missed") return void mark(a.id);
              setChoice(props.missedChoice);
              setChoiceError(false);
              setMissing(true);
            }}
          >
            {a.label}
          </button>
        ))}
        {props.attendance && !missing && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => mark(null)}>
            Take the mark off
          </button>
        )}
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {missing && (
        <form className="stack" onSubmit={saveMissed} noValidate>
          <fieldset className="stack" style={{ gap: "0.5rem" }} aria-describedby={choiceError ? "missed-error" : undefined}>
            <legend className="legend">What about the missed lesson?</legend>
            {MISSED_CHOICES.map((c) => (
              <label key={c.id} className="choice">
                <input type="radio" name="missed-choice" checked={choice === c.id} onChange={() => { setChoice(c.id); setChoiceError(false); }} />
                <span>
                  <strong>{c.label}</strong>
                  <span className="hint">{c.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {choiceError && (
            <p id="missed-error" className="error-text" role="alert" style={{ margin: 0 }}>
              Choose what happens with the missed lesson.
            </p>
          )}
          <div className="row">
            <button type="submit" className="btn" disabled={busy}>
              {busy ? "Saving…" : "Save missed lesson"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setMissing(false)}>
              Never mind
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
