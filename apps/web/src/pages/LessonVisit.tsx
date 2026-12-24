import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { EMPTY_LESSON_NOTE, LESSON_NOTE_MAX, formatMinute, type LessonNote } from "@sas/core";
import { Alert } from "../components/Alert";
import { LessonMark } from "../components/LessonMark";
import { MakeupLesson } from "../components/MakeupLesson";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { lessons, type LessonDetail } from "../lib/lessons";

type Message = { kind: "success" | "error"; text: string } | null;

/** After a lesson (owner, 2026-12-24): attendance, what was covered, what to practice, and a private note. */
export function LessonVisit() {
  const { business } = useCurrentBusiness();
  const { appointmentId = "", date = "" } = useParams();
  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  const [note, setNote] = useState<LessonNote>(EMPTY_LESSON_NOTE);
  const [share, setShare] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  useEffect(() => {
    if (!business) return;
    setLesson(null);
    lessons
      .get(business.id, { appointmentId, date })
      .then((l) => {
        setLesson(l);
        setNote(l.note ?? EMPTY_LESSON_NOTE);
        // Shared unless the teacher says otherwise.
        setShare(l.hasNote ? l.shared : true);
      })
      .catch((e) => setError(e instanceof ApiError && e.status !== 404 ? e.message : "That lesson isn't on the schedule, or isn't yours to see."));
  }, [business, appointmentId, date]);
  // Leaving with a note that isn't saved asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (!business || (!lesson && !error)) return <p role="status">Loading…</p>;
  if (!lesson) return <div className="stack"><PageTitle>Lesson</PageTitle><Alert kind="error">{error}</Alert></div>;
  const first = lesson.clientName.split(" ")[0]!;
  const early = date > lesson.today;
  const set = (part: keyof LessonNote) => (e: { target: { value: string } }) => {
    setNote((n) => ({ ...n, [part]: e.target.value }));
    setDirty(true);
    setMessage(null);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      setLesson(await lessons.save(business!.id, { appointmentId, date }, note, share));
      setDirty(false);
      setMessage({ kind: "success", text: share && (note.covered.trim() || note.practice.trim()) ? "Saved. It shows in the client portal." : "Saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Your words are still here: try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub={`${longDate(date)}, ${formatMinute(lesson.startMinute)} with ${lesson.teacher}${lesson.serviceName ? ` · ${lesson.serviceName}` : ""}`}>{lesson.clientName}</PageTitle>
      <div className="row">
        <Link className="btn btn-secondary" to={`/lessons/students/${lesson.clientId}`}>All of {first}'s lessons</Link>
        <Link className="btn btn-secondary" to={`/schedule?date=${date}`}>Schedule</Link>
      </div>
      {early ? (
        <Alert kind="info">This lesson hasn't happened yet. Attendance and the note open on the day.</Alert>
      ) : (
        <section className="card stack" aria-labelledby="attendance-title">
          <h2 id="attendance-title" style={{ margin: 0 }}>Did {first} come?</h2>
          {marked && <Alert kind="success">{marked}</Alert>}
          {lesson.canMark && (
            <LessonMark
              businessId={business.id}
              visit={lesson}
              attendance={lesson.attendance}
              missedChoice={lesson.missedChoice}
              madeUp={lesson.madeUp}
              onMarked={(l, text) => {
                setLesson(l);
                setMarked(text);
              }}
            />
          )}
        </section>
      )}
      <MakeupLesson businessId={business.id} lesson={lesson} onChanged={setLesson} />
      {lesson.last && (lesson.last.practice || lesson.last.covered) && (
        <section className="card stack" aria-labelledby="last-title">
          <h2 id="last-title" style={{ margin: 0 }}>Last time, {longDate(lesson.last.date)}</h2>
          {lesson.last.practice && <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><strong>Practice: </strong>{lesson.last.practice}</p>}
          {lesson.last.covered && <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><strong>Covered: </strong>{lesson.last.covered}</p>}
        </section>
      )}
      {lesson.note && !early && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="note-title">
          <h2 id="note-title" style={{ margin: 0 }}>Lesson note</h2>
          <TextArea label="What we covered" rows={3} maxLength={LESSON_NOTE_MAX} value={note.covered} onChange={set("covered")} />
          <TextArea label="Homework or practice" rows={3} maxLength={LESSON_NOTE_MAX} value={note.practice} onChange={set("practice")} />
          <label className="choice">
            <input
              type="checkbox"
              checked={share}
              onChange={(e) => {
                setShare(e.target.checked);
                setDirty(true);
              }}
            />
            <span>
              Share with the family
              <span className="hint">What you covered and the practice show in the client portal. Never the private note.</span>
            </span>
          </label>
          <TextArea label="Private note" hint={`Only ${first}'s teachers and the owner see this.`} rows={2} maxLength={LESSON_NOTE_MAX} value={note.privateNote} onChange={set("privateNote")} />
          {message && <Alert kind={message.kind}>{message.text}</Alert>}
          <button type="submit" className="btn btn-block" disabled={busy}>{busy ? "Saving…" : "Save note"}</button>
        </form>
      )}
    </div>
  );
}
