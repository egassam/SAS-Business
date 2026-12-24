import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatMinute } from "@sas/core";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { notes, type NoteToFinish } from "../lib/notes";
import { lessons } from "../lib/lessons";
import { training } from "../lib/training";
import { Alert } from "./Alert";

/**
 * Notes to finish (owner, 2026-12-20): your own visits of the last two weeks that still need their SOAP note,
 * with Write note (or Continue note for a draft). On the home screen it shows the first three and hides
 * itself when there are none. Personal training visits get the trainer's visit form instead (owner, 2026-12-23).
 */
export function NotesToFinish({ businessId, card = false, lessonsOnly = false }: { businessId: string; card?: boolean; /** On the Lessons page: only lessons not marked yet. */ lessonsOnly?: boolean }) {
  const [visits, setVisits] = useState<NoteToFinish[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    notes
      .toFinish(businessId)
      .then((r) => setVisits(lessonsOnly ? r.visits.filter((v) => v.lesson) : r.visits))
      .catch(() => setVisits(card ? [] : null));
  }, [businessId, card, lessonsOnly]);
  const onlyLessons = !!visits?.length && visits.every((v) => v.lesson);

  if (card && !visits?.length) return null;
  if (!visits) return <p role="status">Loading…</p>;

  async function open(v: NoteToFinish) {
    if (v.lesson) return navigate(lessons.path(v));
    const page = v.training ? "/training-visits" : "/notes";
    if (v.noteId) return navigate(`${page}/${v.noteId}`);
    setOpening(`${v.appointmentId}:${v.date}`);
    setError(null);
    try {
      navigate(`${page}/${await (v.training ? training.start(businessId, v) : notes.startForVisit(businessId, v))}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't start it. Try again.");
      setOpening(null);
    }
  }

  const shown = card ? visits.slice(0, 3) : visits;
  const list = (
    <>
      {error && <Alert kind="error">{error}</Alert>}
      {visits.length === 0 ? (
        <p>All caught up: every visit of the last two weeks has its note, visit form or attendance.</p>
      ) : (
        <ul className="visit-list">
          {shown.map((v) => (
            <li key={`${v.appointmentId}:${v.date}`} className="card row" style={{ justifyContent: "space-between" }}>
              <span style={{ flex: "1 1 12rem" }}>
                <strong>{v.clientName}</strong>
                <br />
                <span className="hint">
                  {shortDate(v.date)}, {formatMinute(v.startMinute)}
                  {v.serviceName ? ` · ${v.serviceName}` : ""}
                  {v.noteId ? " · draft" : ""}
                </span>
              </span>
              <button type="button" className="btn" disabled={opening === `${v.appointmentId}:${v.date}`} onClick={() => void open(v)}>
                {v.lesson ? "Mark lesson" : v.training ? (v.noteId ? "Continue visit form" : "Fill in visit form") : v.noteId ? "Continue note" : "Write note"}
                <span className="visually-hidden"> for {v.clientName}, {shortDate(v.date)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  if (!card) return list;
  return (
    <section className="card stack" aria-labelledby="notes-to-finish-title">
      <h2 id="notes-to-finish-title" style={{ margin: 0 }}>
        {onlyLessons ? "Lessons to mark" : "Notes to finish"} ({visits.length})
      </h2>
      {list}
      {visits.length > 3 && (
        <p style={{ margin: 0 }}>
          <Link to="/notes/to-finish">See all {visits.length}</Link>
        </p>
      )}
    </section>
  );
}
