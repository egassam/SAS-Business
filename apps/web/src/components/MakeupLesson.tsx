import { useState } from "react";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { lessons, type LessonDetail } from "../lib/lessons";
import { Alert } from "./Alert";

/** What a make-up lesson costs, in words: nothing when the missed one was already paid for. */
export const makeupText = (m: { date: string; paid: boolean }): string =>
  `Make-up for the lesson missed on ${longDate(m.date)}. ${m.paid ? "That one was already paid for or billed, so there's nothing to pay." : "That one wasn't charged, so this one is paid like any lesson."}`;

/** Marks a single visit as the make-up for the student's oldest missed lesson (owner, 2026-12-24). Nothing to show when none is owed. */
export function MakeupLesson({ businessId, lesson, onChanged }: { businessId: string; lesson: LessonDetail; onChanged: (l: LessonDetail) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const oldest = lesson.makeupsOwed.find((o) => o.date < lesson.date);
  const offer = !lesson.repeating && lesson.canMark && !!oldest;
  if (!lesson.makeup && !offer) return null;
  async function set(on: boolean) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await lessons.makeup(businessId, lesson, on));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="makeup-title">
      <h2 id="makeup-title" style={{ margin: 0 }}>Make-up lesson</h2>
      <p role="status" style={{ margin: 0 }}>
        {lesson.makeup ? makeupText(lesson.makeup) : `You owe ${lesson.clientName.split(" ")[0]} a make-up for ${longDate(oldest!.date)}${lesson.makeupsOwed.length > 1 ? ` and ${lesson.makeupsOwed.length - 1} more` : ""}.`}
      </p>
      {error && <Alert kind="error">{error}</Alert>}
      {lesson.canMark && (
        <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} disabled={busy} onClick={() => set(!lesson.makeup)}>
          {lesson.makeup ? "This isn't a make-up lesson" : "This is a make-up lesson"}
        </button>
      )}
    </section>
  );
}
