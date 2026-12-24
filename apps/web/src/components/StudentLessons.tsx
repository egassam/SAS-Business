import { useEffect, useState } from "react";
import { Link } from "react-router";
import { attendanceText } from "@sas/core";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { lessons, type StudentRecord } from "../lib/lessons";
import { Alert } from "./Alert";

/** One student's lessons, newest first: attendance, make-ups owed, and the notes for their teachers and the owner. */
export function StudentLessons({ businessId, clientId, canMark, hideEmpty = false, onLoaded }: { businessId: string; clientId: string; canMark: boolean; hideEmpty?: boolean; onLoaded?: (r: StudentRecord) => void }) {
  const [record, setRecord] = useState<StudentRecord | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    lessons
      .student(businessId, clientId)
      .then((r) => {
        setRecord(r);
        onLoaded?.(r);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError && e.status === 404 ? "That student isn't here, or isn't yours to see." : "Lessons didn't load. Try again." }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, clientId]);

  async function madeUp(lessonId: string, date: string) {
    if (!window.confirm(`Mark the lesson missed on ${longDate(date)} as made up?`)) return;
    try {
      await lessons.madeUp(businessId, lessonId, true);
      setRecord(await lessons.student(businessId, clientId));
      setMessage({ kind: "success", text: "Marked as made up." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    }
  }

  if (hideEmpty && record && !record.lessons.length) return null;
  const shown = all ? record?.lessons : record?.lessons.slice(0, 5);
  return (
    <section className="card stack" aria-labelledby="student-lessons-title">
      <h2 id="student-lessons-title" style={{ margin: 0 }}>Lessons</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!record && !message && <p role="status">Loading…</p>}
      {record && record.makeupsOwed.length > 0 && (
        <div className="alert alert-caution stack">
          <strong>Make-up lessons owed: {record.makeupsOwed.length}</strong>
          <ul className="visit-list">
            {record.makeupsOwed.map((o) => (
              <li key={o.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>Missed {longDate(o.date)}</span>
                {canMark && (
                  <button type="button" className="btn btn-secondary" onClick={() => madeUp(o.id, o.date)}>
                    Made up already<span className="visually-hidden">: {longDate(o.date)}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          <span className="hint">When you book the make-up, open it on the schedule and choose This is a make-up lesson.</span>
        </div>
      )}
      {record && !record.lessons.length && <p style={{ margin: 0 }}>No lessons marked yet. Open a lesson on the schedule to mark attendance and write a note.</p>}
      {shown && shown.length > 0 && (
        <ul className="visit-list">
          {shown.map((l) => (
            <li key={l.id} className="card stack" style={{ gap: "0.35rem" }}>
              <Link to={lessons.path(l)}>
                <strong>{longDate(l.date)}</strong>
              </Link>
              <span className="hint">
                {attendanceText(l.attendance, l.missedChoice, l.madeUp)}
                {l.madeUpOn ? ` on ${longDate(l.madeUpOn)}` : ""}
                {l.teacher ? ` · ${l.teacher}` : ""}
                {l.note ? (l.shared ? " · shared" : " · not shared") : ""}
              </span>
              {l.note?.covered && <Part label="Covered" text={l.note.covered} />}
              {l.note?.practice && <Part label="Practice" text={l.note.practice} />}
              {l.note?.privateNote && <Part label="Private note" text={l.note.privateNote} />}
            </li>
          ))}
        </ul>
      )}
      {record && !all && record.lessons.length > 5 && (
        <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setAll(true)}>
          Show all {record.lessons.length} lessons
        </button>
      )}
    </section>
  );
}

const Part = ({ label, text }: { label: string; text: string }) => (
  <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
    <strong>{label}: </strong>
    {text}
  </p>
);
