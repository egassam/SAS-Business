import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { fitness, type TeamFormCheck } from "../lib/workouts";
import { Alert } from "./Alert";
import { VideoPlayer } from "./VideoPlayer";

/** Form checks sent to the person signed in: the ones to answer, or everything from one client. Shows nothing when there are none. */
export function TeamFormChecks({ businessId, clientId }: { businessId: string; clientId?: string }) {
  const [list, setList] = useState<TeamFormCheck[]>([]);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(async () => setList((await fitness.formChecks(businessId, clientId)).checks), [businessId, clientId]);
  useEffect(() => {
    load().catch(() => setMessage({ kind: "error", text: "Could not load the videos sent to you." }));
  }, [load]);
  if (!list.length && !message) return null;
  return (
    <section className={clientId ? "card stack" : "stack"} aria-labelledby="form-checks-title">
      <h2 id="form-checks-title" style={{ margin: 0 }}>{clientId ? "Videos sent to you" : "Videos to answer"}</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <ul className="visit-list">
        {list.map((c) => (
          <li key={c.id} className="lines">
            <span>
              <strong>{clientId ? (c.exercise ?? "Video") : <Link to={`/workouts/people/${c.clientId}`}>{c.name}</Link>}</strong>
              {!clientId && c.exercise ? `, ${c.exercise}` : ""} ({shortDate(c.sentAt.slice(0, 10))})
            </span>
            {c.note && <span>“{c.note}”</span>}
            {c.video === "ready" ? <VideoPlayer src={fitness.formCheckVideo(businessId, c.id)} name={`${c.name}, ${c.exercise ?? "video"}`} /> : <span className="muted">The video was deleted.</span>}
            {c.reply ? (
              <span className="form-reply">You: “{c.reply}”</span>
            ) : (
              <Answer
                c={c}
                send={async (text) => {
                  const r = await fitness.replyFormCheck(businessId, c.id, text);
                  await load();
                  const first = c.name.split(" ")[0];
                  setMessage(r.emailed ? { kind: "success", text: `Sent. ${first} got an email that you answered.` } : { kind: "error", text: `Saved, but ${first} wasn't emailed: ${r.problem}. Let them know there's an answer on their workouts page.` });
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Answer({ c, send }: { c: TeamFormCheck; send: (text: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = `answer-${c.id}`;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) {
      setError("Write your answer first.");
      return document.getElementById(id)?.focus();
    }
    setBusy(true);
    setError(null);
    try {
      await send(text.trim());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't send. Try again.");
      setBusy(false);
    }
  }
  return (
    <form className="stack form-answer" onSubmit={submit} noValidate aria-label={`Answer ${c.name}`}>
      <div className="field">
        <label htmlFor={id}>Your answer</label>
        <span className="hint" id={`${id}-hint`}>They read it on their phone. The email only says there's an answer.</span>
        <textarea id={id} rows={3} maxLength={2000} value={text} aria-invalid={!!error} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`} onChange={(e) => setText(e.target.value)} />
        {error && <span className="error-text" id={`${id}-error`} role="alert">{error}</span>}
      </div>
      <button className="btn" style={{ justifySelf: "start" }} type="submit" disabled={busy}>{busy ? "Sending…" : "Send answer"}</button>
    </form>
  );
}
