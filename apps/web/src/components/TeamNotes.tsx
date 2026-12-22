import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { fitness, type TeamNotesInfo } from "../lib/workouts";
import { Alert } from "./Alert";

/**
 * Short notes between a client's trainers and the providers who treat them, such as a massage therapist (owner, 2026-12-22).
 * Only while the client's OK stands. Shows nothing for a client with no trainer, or to someone it isn't open to.
 */
export function TeamNotes({ businessId, clientId, first }: { businessId: string; clientId: string; first: string }) {
  const [data, setData] = useState<TeamNotesInfo | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => fitness.notes(businessId, clientId).then(setData).catch(() => setData(null)), [businessId, clientId]);
  useEffect(() => void load(), [load]);
  if (!data?.hasTrainer) return null;
  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      await load();
      setMessage({ kind: "success", text: done });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "That didn't save. Try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return setMessage({ kind: "error", text: "Write a note first." });
    if (await run(() => fitness.addNote(businessId, clientId, text.trim()), "Note added.")) setText("");
  }
  return (
    <section className="card stack" aria-labelledby="team-notes-title">
      <h2 id="team-notes-title" style={{ margin: 0 }}>Notes between trainer and therapist</h2>
      <p className="hint" style={{ margin: 0 }}>Short notes between {first}'s trainers and the providers who see {first}'s record here. Only with {first}'s OK.</p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!data.ok ? (
        <>
          <p style={{ margin: 0 }}>{first} hasn't agreed yet. They can turn it on from their phone on the Workouts page, or you can write down that they agreed.</p>
          <label className="choice">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>I asked, and {first} (or a parent, if under 18) agreed</span>
          </label>
          <button className="btn" style={{ justifySelf: "start" }} type="button" disabled={busy || !agreed} onClick={() => void run(() => fitness.setNotesOk(businessId, clientId, true), "Notes are on.")}>Turn on notes</button>
        </>
      ) : (
        <>
          <form className="stack" onSubmit={add} noValidate aria-label="Add a note">
            <div className="field">
              <label htmlFor="team-note">New note</label>
              <textarea id="team-note" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
            </div>
            <button className="btn btn-block" type="submit" disabled={busy}>Add note</button>
          </form>
          {data.notes.length === 0 && <p className="muted" style={{ margin: 0 }}>No notes yet.</p>}
          <ul className="visit-list">
            {data.notes.map((n) => (
              <li key={n.id} className="lines">
                <span className="muted">{n.mine ? "You" : n.by}, {shortDate(n.at.slice(0, 10))}</span>
                <span style={{ whiteSpace: "pre-wrap" }}>{n.text}</span>
                {n.mine && (
                  <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => window.confirm("Delete this note?") && void run(() => fitness.removeNote(businessId, clientId, n.id), "Note deleted.")}>
                    Delete<span className="visually-hidden"> note from {shortDate(n.at.slice(0, 10))}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="hint" style={{ margin: 0 }}>{data.byClient ? `${first} agreed on their phone.` : `Someone here wrote down that ${first} agreed.`} Turning it off hides the notes; nothing is deleted.</p>
          <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => { setAgreed(false); void run(() => fitness.setNotesOk(businessId, clientId, false), "Notes are off."); }}>Turn off notes</button>
        </>
      )}
    </section>
  );
}
