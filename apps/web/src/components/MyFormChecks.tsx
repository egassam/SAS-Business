import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FORM_CHECK_KEEP_DAYS } from "@sas/core";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { checkVideo, sendVideo } from "../lib/video";
import { workouts, type Exercise, type MyFormChecks as Data } from "../lib/workouts";
import { Alert } from "./Alert";
import { SendingVideo, VideoPlayer } from "./VideoPlayer";

const say = (e: unknown) => (e instanceof ApiError ? e.message : "There's no signal right now. Please try again in a moment.");

/** On the member's phone (owner, 2026-12-23): film a set, choose who it's for, and read what they wrote back. */
export function MyFormChecks({ gym, personId, exercises }: { gym: string; personId: string; exercises: Exercise[] }) {
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [trainerId, setTrainerId] = useState("");
  const [exerciseId, setExerciseId] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ who?: string; video?: string }>({});
  const [percent, setPercent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => setData(await workouts.formChecks(gym, personId)), [gym, personId]);
  useEffect(() => {
    load().catch((e) => setMessage({ kind: "error", text: say(e) }));
  }, [load]);
  // While one is being made ready, looked at again every few seconds.
  const working = !!data?.checks.some((c) => c.video === "processing");
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void load().catch(() => undefined), 5000);
    return () => clearInterval(t);
  }, [working, load]);

  async function run(work: () => Promise<unknown>, text: string) {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      await load();
      if (text) setMessage({ kind: "success", text });
    } catch (e) {
      setMessage({ kind: "error", text: say(e) });
    } finally {
      setBusy(false);
    }
  }
  if (!data) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>;
  if (!data.on) return <Alert kind="info">Videos aren't available yet.</Alert>;
  const people = data.people;
  const chosen = trainerId || (people.length === 1 ? people[0]!.userId : "");

  async function choose(f: File) {
    setFile(null);
    const problem = await checkVideo(f);
    setErrors((e) => ({ ...e, video: problem ?? undefined }));
    if (!problem) setFile(f);
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    const next = { who: chosen ? undefined : "Choose who it's for.", video: file ? undefined : "Choose or film a video." };
    setErrors(next);
    if (next.who || next.video) return document.getElementById(next.who ? "check-who" : "check-video")?.focus();
    setBusy(true);
    setMessage(null);
    let id: string | null = null;
    try {
      id = (await workouts.newFormCheck(gym, personId, { trainerId: chosen, exerciseId: exerciseId || null, note: note.trim() })).id;
      setPercent(0);
      await sendVideo(workouts.formCheckVideo(gym, personId, id), file!, setPercent);
    } catch (err) {
      // The video never arrived, so nothing about it stays.
      if (id) await workouts.deleteFormCheck(gym, personId, id).catch(() => undefined);
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The video didn't send. Check your signal and try again." });
      setPercent(null);
      setBusy(false);
      return;
    }
    setPercent(null);
    setBusy(false);
    setOpen(false);
    setFile(null);
    setNote("");
    setMessage({ kind: "success", text: `Sent to ${people.find((p) => p.userId === chosen)?.name}. You'll get an email when they answer.` });
    await load().catch(() => undefined);
  }

  return (
    <>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {data.age === "minor" ? (
        <Alert kind="info">Form-check videos are only for people 18 or older. Ask your trainer to watch a set in person.</Alert>
      ) : !data.canAdd ? (
        <Alert kind="info">Your membership isn't active, so you can look at your videos but not send new ones.</Alert>
      ) : data.age === "ask" ? (
        <section className="card stack" aria-labelledby="age-title">
          <h2 id="age-title" style={{ margin: 0 }}>Before you start</h2>
          <p style={{ margin: 0 }}>Form-check videos are only for people 18 or older.</p>
          <div className="row">
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void run(() => workouts.progress(gym, personId).age(true), "")}>I'm 18 or older</button>
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void run(() => workouts.progress(gym, personId).age(false), "")}>I'm under 18</button>
          </div>
        </section>
      ) : !open ? (
        <>
          <p style={{ margin: 0 }}>Film a set, up to 1 minute, and your trainer writes back about your form.</p>
          <button className="btn btn-block" type="button" onClick={() => { setMessage(null); setOpen(true); }}>Send a video</button>
        </>
      ) : (
        <form className="card stack" onSubmit={send} noValidate aria-label="Send a video">
          <div className="field">
            <label htmlFor="check-who">Who is it for?</label>
            <span className="hint" id="check-who-hint">Only the person you choose sees the video.</span>
            <select id="check-who" value={chosen} disabled={busy} aria-invalid={!!errors.who} aria-describedby={`check-who-hint${errors.who ? " check-who-error" : ""}`} onChange={(e) => setTrainerId(e.target.value)}>
              {people.length !== 1 && <option value="">Choose a person</option>}
              {people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </select>
            {errors.who && <span className="error-text" id="check-who-error" role="alert">{errors.who}</span>}
          </div>
          <div className="field">
            <label htmlFor="check-exercise">Exercise (optional)</label>
            <select id="check-exercise" value={exerciseId} disabled={busy} onChange={(e) => setExerciseId(e.target.value)}>
              <option value="">Not in the list</option>
              {exercises.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="check-note">What should they look at? (optional)</label>
            <textarea id="check-note" rows={2} maxLength={500} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="field">
            <span id="check-video-hint" className="hint">Up to 1 minute. Try to keep other people out of the picture. It's deleted after {FORM_CHECK_KEEP_DAYS} days, or sooner if you delete it.</span>
            <input
              ref={input}
              type="file"
              accept="video/*"
              className="visually-hidden"
              tabIndex={-1}
              aria-label="Choose a video"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void choose(f);
              }}
            />
            <button id="check-video" className="btn btn-secondary btn-block" type="button" disabled={busy} aria-describedby={`check-video-hint${errors.video ? " check-video-error" : ""}`} onClick={() => input.current?.click()}>
              {file ? "Choose a different video" : "Film or choose a video"}
            </button>
            {errors.video && <span className="error-text" id="check-video-error" role="alert">{errors.video}</span>}
            <span role="status" className="hint">{file ? "Video chosen." : ""}</span>
          </div>
          {percent !== null && <SendingVideo percent={percent} />}
          <button className="btn btn-block" type="submit" disabled={busy}>{busy ? "Sending…" : "Send"}</button>
          {!busy && <button className="btn btn-secondary btn-block" type="button" onClick={() => { setOpen(false); setFile(null); setErrors({}); }}>Cancel</button>}
        </form>
      )}
      {data.checks.length > 0 && (
        <section className="stack" aria-labelledby="sent-title">
          <h2 id="sent-title" style={{ margin: 0 }}>Your videos</h2>
          <ul className="visit-list">
            {data.checks.map((c) => {
              const name = `${c.exercise ?? "Video"}, ${shortDate(c.sentAt.slice(0, 10))}`;
              return (
                <li key={c.id} className="lines">
                  <span><strong>{name}</strong>, for {c.trainer}</span>
                  {c.note && <span>You: “{c.note}”</span>}
                  {c.reply ? <span className="form-reply">{c.trainer}: “{c.reply}”</span> : c.closed ? <span>They aren't your trainer any more, so they can't see it. Delete it, and send it to someone else.</span> : c.video === "ready" ? <span className="muted">Waiting for an answer.</span> : null}
                  {c.video === "processing" && <span className="muted">Getting the video ready. You can close this page.</span>}
                  {c.video === "failed" && <span className="error-text">This video didn't work. Delete it and send it again.</span>}
                  {c.video === "gone" && <span className="muted">The video was deleted.</span>}
                  {c.video === "ready" && <VideoPlayer src={workouts.formCheckVideo(gym, personId, c.id)} name={name} />}
                  {(c.video !== "gone" || !c.reply) && (
                    <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => window.confirm("Delete this video for good?") && void run(() => workouts.deleteFormCheck(gym, personId, c.id), "Video deleted.")}>
                      Delete<span className="visually-hidden"> video: {name}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
