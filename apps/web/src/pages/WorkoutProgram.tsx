import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { PROGRAM_GOALS, PROGRAM_GOAL_LABELS, PROGRAM_LEVELS, PROGRAM_LEVEL_LABELS, type Program, type ProgramAsk, type ProgramGoal, type ProgramLevel } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { EMPTY_PROGRAM, ProgramEditor } from "../components/ProgramEditor";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { fitness, type Exercise } from "../lib/workouts";

/** Make or change a program; a new one can start from an AI draft, which is only saved once the trainer saves it. */
export function WorkoutProgram() {
  const { programId = "new" } = useParams();
  const isNew = programId === "new";
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [exercises, setExercises] = useState<Exercise[] | null>(null);
  const [start, setStart] = useState<{ n: number; program: Program }>({ n: 0, program: EMPTY_PROGRAM });
  const [forMembers, setForMembers] = useState(false);
  const [ask, setAsk] = useState<ProgramAsk>({ goal: "general", level: "new", days: 3, minutes: 45 });
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const id = business?.id;
  useEffect(() => {
    if (!id) return;
    Promise.all([fitness.home(id), isNew ? null : fitness.programs(id)])
      .then(([h, r]) => {
        const p = r?.programs.find((x) => x.id === programId);
        if (r && !p) return setMessage({ kind: "error", text: "This program isn't there any more." });
        if (p) {
          setStart((s) => ({ n: s.n + 1, program: { name: p.name, about: p.about, days: p.days } }));
          setForMembers(p.forMembers);
        }
        setExercises(h.exercises);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load this program." }));
  }, [id, programId, isNew]);
  if (!business) return null;

  async function run(work: () => Promise<{ kind: "success" | "info"; text: string } | null>, fallback: string) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await work());
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : fallback });
    } finally {
      setBusy(false);
    }
  }
  const draft = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await fitness.draftProgram(business.id, ask);
      setStart((s) => ({ n: s.n + 1, program: r.program }));
      return { kind: "info", text: "Here's a draft. Check every day and change what you like. It isn't saved until you save it." };
    }, "The draft didn't come. Try again.");
  };
  const save = (p: Program) =>
    void run(async () => {
      if (isNew) {
        await fitness.addProgram(business.id, { ...p, forMembers });
        navigate("/workouts/programs");
        return null;
      }
      await fitness.changeProgram(business.id, programId, { ...p, forMembers });
      return { kind: "success", text: "Saved. People already on this program keep their own copy." };
    }, "That didn't save. Try again.");

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle>{isNew ? "Make a program" : "Change a program"}</PageTitle>
      <p style={{ margin: 0 }}><Link to="/workouts/programs">Back to programs</Link></p>
      {!exercises ? (
        message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>
      ) : exercises.length === 0 ? (
        <Alert kind="info">Add exercises first, on the Workouts screen.</Alert>
      ) : (
        <>
          {isNew && (
            <form className="card stack" onSubmit={draft} aria-labelledby="draft-title">
              <h2 id="draft-title" style={{ margin: 0 }}>Start with an AI draft (optional)</h2>
              <p className="hint" style={{ margin: 0 }}>The AI is told only these choices and your exercise names, never anything about a client.</p>
              <div className="set-fields">
                <div className="field">
                  <label htmlFor="ask-goal">Goal</label>
                  <select id="ask-goal" value={ask.goal} onChange={(e) => setAsk({ ...ask, goal: e.target.value as ProgramGoal })}>
                    {PROGRAM_GOALS.map((g) => <option key={g} value={g}>{PROGRAM_GOAL_LABELS[g]}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ask-level">Level</label>
                  <select id="ask-level" value={ask.level} onChange={(e) => setAsk({ ...ask, level: e.target.value as ProgramLevel })}>
                    {PROGRAM_LEVELS.map((l) => <option key={l} value={l}>{PROGRAM_LEVEL_LABELS[l]}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ask-days">Days a week</label>
                  <select id="ask-days" value={ask.days} onChange={(e) => setAsk({ ...ask, days: Number(e.target.value) })}>
                    {[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ask-minutes">Minutes a workout</label>
                  <select id="ask-minutes" value={ask.minutes} onChange={(e) => setAsk({ ...ask, minutes: Number(e.target.value) })}>
                    {[20, 30, 45, 60, 75, 90].map((n) => <option key={n}>{n}</option>)}
                  </select>
                </div>
              </div>
              <button className="btn btn-block" type="submit" disabled={busy}>{busy ? "Working…" : "Write a draft"}</button>
            </form>
          )}
          {message && <Alert kind={message.kind}>{message.text}</Alert>}
          <ProgramEditor
            key={start.n}
            start={start.program}
            exercises={exercises}
            busy={busy}
            saveLabel="Save program"
            onSave={save}
            extra={
              <label className="choice">
                <input type="checkbox" checked={forMembers} onChange={(e) => setForMembers(e.target.checked)} />
                <span>
                  <strong>Members can choose it</strong>
                  <span className="hint">Anyone who can use workouts sees it on their phone and can start it themselves.</span>
                </span>
              </label>
            }
          />
          {!isNew && (
            <button
              className="btn btn-danger"
              style={{ justifySelf: "start" }}
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm("Remove this program from your list? People already on it keep their own copy.")) return;
                void run(async () => { await fitness.removeProgram(business.id, programId); navigate("/workouts/programs"); return null; }, "That didn't work. Try again.");
              }}
            >
              Remove program
            </button>
          )}
        </>
      )}
    </div>
  );
}
