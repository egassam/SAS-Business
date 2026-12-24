import { useEffect, useState } from "react";
import { attendanceText, type LessonAttendance, type MissedChoice } from "@sas/core";
import { api } from "../lib/api";
import { longDate } from "../lib/dates";
import { Alert } from "./Alert";

interface Lesson { id: string; date: string; teacher: string; attendance: LessonAttendance | null; missedChoice: MissedChoice | null; madeUp: boolean; covered: string; practice: string }
interface Student { id: string; name: string; makeupsOwed: number; lessons: Lesson[] }

/** Lessons in the client portal (owner, 2026-12-24): attendance, what was covered and what to practice, for each student. */
export function PortalLessons({ slug, signedOut }: { slug: string; signedOut: (err: unknown) => boolean }) {
  const [people, setPeople] = useState<Student[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    api<{ people: Student[] }>(`/api/portal/${slug}/lessons`)
      .then((r) => setPeople(r.people))
      .catch((err) => {
        if (!signedOut(err)) setError(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  if (!people.length && !error) return null;
  return (
    <section className="card stack" aria-labelledby="lessons-title">
      <h2 id="lessons-title">Lessons</h2>
      {error && <Alert kind="error">Lessons didn't load. Reload this page to try again.</Alert>}
      {people.map((p) => {
        // What to practice now comes first; the rest folds away.
        const [now, ...before] = p.lessons;
        return (
          <div key={p.id} className="stack" style={{ gap: "0.75rem" }}>
            <h3 style={{ margin: 0 }}>{p.name}</h3>
            {p.makeupsOwed > 0 && (
              <p style={{ margin: 0 }}>
                <strong>{p.makeupsOwed === 1 ? "1 make-up lesson" : `${p.makeupsOwed} make-up lessons`}</strong> to book.
              </p>
            )}
            <OneLesson l={now!} />
            {before.length > 0 && (
              <details>
                <summary>
                  Earlier lessons<span className="visually-hidden"> for {p.name}</span> ({before.length})
                </summary>
                <div className="stack" style={{ marginTop: "0.5rem" }}>
                  {before.map((l) => (
                    <OneLesson key={l.id} l={l} />
                  ))}
                </div>
              </details>
            )}
          </div>
        );
      })}
    </section>
  );
}

function OneLesson({ l }: { l: Lesson }) {
  const line = { margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;
  return (
    <div className="stack" style={{ gap: "0.35rem" }}>
      <p style={{ margin: 0 }}>
        <strong>{longDate(l.date)}</strong>
        {l.teacher ? ` with ${l.teacher}` : ""}
        {l.attendance ? ` · ${attendanceText(l.attendance, l.missedChoice, l.madeUp)}` : ""}
      </p>
      {l.practice && (
        <p style={line}>
          <strong>Practice: </strong>
          {l.practice}
        </p>
      )}
      {l.covered && (
        <p style={line}>
          <strong>Covered: </strong>
          {l.covered}
        </p>
      )}
    </div>
  );
}
