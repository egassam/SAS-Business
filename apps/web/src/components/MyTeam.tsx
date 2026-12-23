import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CHECKIN_ANSWERS, CHECKIN_LABELS, CHECKIN_QUESTIONS, checkinText, type Checkin, type CheckinQuestion } from "@sas/core";
import { ApiError } from "../lib/api";
import { workouts, type MyTeamInfo } from "../lib/workouts";
import { Alert } from "./Alert";
import { TrainerSays } from "./TrainerSays";

const say = (e: unknown) => (e instanceof ApiError ? e.message : "There's no signal right now. Please try again in a moment.");

/** On the member's phone: this week's check-in for their trainer, and their OK for the team to share notes. Only with a trainer. */
export function MyTeam({ gym, personId, canAdd }: { gym: string; personId: string; canAdd: boolean }) {
  const [data, setData] = useState<MyTeamInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [answers, setAnswers] = useState<Partial<Record<CheckinQuestion, number>>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  // With no signal it isn't shown: logging sets doesn't need it.
  const load = useCallback(() => workouts.team(gym, personId).then(setData).catch(() => undefined), [gym, personId]);
  useEffect(() => void load(), [load]);
  const visits = data && data.visits.length > 0 && (
    <section className="card stack" aria-labelledby="from-trainer-title">
      <h2 id="from-trainer-title" style={{ margin: 0 }}>From your trainer</h2>
      <TrainerSays visits={data.visits} />
    </section>
  );
  if (!data?.trainers.length) return visits || null;
  const trainers = data.trainers.join(" and ");
  const done = data.checkin;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (CHECKIN_QUESTIONS.some((q) => !answers[q])) return setMessage({ kind: "error", text: "Answer all three questions." });
    setBusy(true);
    setMessage(null);
    try {
      await workouts.checkin(gym, personId, { ...(answers as Record<CheckinQuestion, number>), note: note.trim() } satisfies Checkin);
      await load();
      setOpen(false);
      setMessage({ kind: "success", text: `Sent to ${trainers}.` });
    } catch (err) {
      setMessage({ kind: "error", text: say(err) });
    } finally {
      setBusy(false);
    }
  }
  async function share(ok: boolean) {
    setMessage(null);
    setData((d) => d && { ...d, notesOk: ok });
    try {
      await workouts.notesOk(gym, personId, ok);
      setMessage({ kind: "success", text: ok ? "They can share notes about you." : "Notes about you are off." });
    } catch (err) {
      setData((d) => d && { ...d, notesOk: !ok });
      setMessage({ kind: "error", text: say(err) });
    }
  }
  return (
    <>
    {visits}
    <section className="card stack" aria-labelledby="my-team-title">
      <h2 id="my-team-title" style={{ margin: 0 }}>Weekly check-in</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {open ? (
        <form className="stack" onSubmit={save} noValidate aria-label="Weekly check-in">
          {CHECKIN_QUESTIONS.map((q) => (
            <fieldset key={q}>
              <legend className="legend">{CHECKIN_LABELS[q]}</legend>
              <div className="chip-row">
                {CHECKIN_ANSWERS.map((a, i) => (
                  <label key={a} className="chip choice-chip">
                    <input type="radio" name={`checkin-${q}`} checked={answers[q] === i + 1} onChange={() => setAnswers({ ...answers, [q]: i + 1 })} />
                    {a}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <div className="field">
            <label htmlFor="checkin-note">Anything {trainers} should know? (optional)</label>
            <textarea id="checkin-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <button className="btn btn-block" type="submit" disabled={busy}>Send to {trainers}</button>
          <button className="btn btn-secondary btn-block" type="button" onClick={() => setOpen(false)}>Cancel</button>
        </form>
      ) : done ? (
        <p style={{ margin: 0 }}>This week: {checkinText(done)}.{done.seen && ` ${trainers} read it.`}</p>
      ) : (
        <p style={{ margin: 0 }}>Three quick questions, so {trainers} knows how your week is going.</p>
      )}
      {!open && canAdd && !done?.seen && (
        <button
          className="btn btn-secondary"
          style={{ justifySelf: "start" }}
          type="button"
          onClick={() => {
            setMessage(null);
            if (done) {
              setAnswers({ week: done.week, energy: done.energy, sleep: done.sleep });
              setNote(done.note);
            }
            setOpen(true);
          }}
        >
          {done ? "Change my answers" : "Check in"}
        </button>
      )}
      <label className="choice">
        <input type="checkbox" checked={data.notesOk} onChange={(e) => void share(e.target.checked)} />
        <span>
          <strong>Let my trainer and therapist share notes about me</strong>
          <span className="hint">Short notes between {trainers} and the people here who treat you, such as a massage therapist: "tight left shoulder, go easy overhead." Off unless you turn it on.</span>
        </span>
      </label>
    </section>
    </>
  );
}
