import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { checkinText, setText, type SetEntry } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ProgramEditor } from "../components/ProgramEditor";
import { todaysDay } from "../components/ProgramToday";
import { TeamFormChecks } from "../components/TeamFormChecks";
import { TeamNotes } from "../components/TeamNotes";
import { ProgressView } from "../components/ProgressView";
import { SetForm } from "../components/SetForm";
import { WorkoutDays } from "../components/WorkoutDays";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, shortDate } from "../lib/dates";
import { fitness, type Exercise, type SavedProgram } from "../lib/workouts";

type Data = Awaited<ReturnType<typeof fitness.person>>;

/** One person's workouts, for their trainer and the owner: their program, logging during a session, and what they've done. */
export function WorkoutPerson() {
  const { clientId = "" } = useParams();
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<Data | null>(null);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [programs, setPrograms] = useState<SavedProgram[]>([]);
  const [error, setError] = useState<string | null>(null);
  const id = business?.id;
  const load = useCallback(async () => {
    if (id) setData(await fitness.person(id, clientId));
  }, [id, clientId]);
  useEffect(() => {
    if (!id) return;
    Promise.all([load(), fitness.home(id).then((h) => setExercises(h.exercises)), fitness.programs(id).then((r) => setPrograms(r.programs))]).catch((e) =>
      setError(e instanceof ApiError && e.status !== 404 ? e.message : "These workouts aren't open to you. Only the person's trainer and the owner see them."),
    );
  }, [id, load]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data || !id) return <p role="status">Loading…</p>;
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      {/* The name isn't in the page title: browser tabs and history keep titles. */}
      <PageTitle sub={data.name}>Workouts</PageTitle>
      <p className="row" style={{ margin: 0 }}>
        <Link to="/workouts">Back to workouts</Link>
        <Link to={`/clients/${clientId}`}>Client page</Link>
      </p>
      <PersonProgram businessId={id} clientId={clientId} data={data} exercises={exercises} programs={programs} onChange={load} />
      {exercises.length > 0 && <LogSession businessId={id} clientId={clientId} data={data} exercises={exercises} onChange={load} />}
      <TeamFormChecks businessId={id} clientId={clientId} />
      <Checkins businessId={id} clientId={clientId} />
      <TeamNotes businessId={id} clientId={clientId} first={data.name.split(" ")[0]!} />
      <ProgressView at={fitness.progress(id, clientId)} exercises={exercises} mine={false} reload={data.sets.length} />
      <h2 style={{ margin: 0 }}>What they've done</h2>
      {data.sets.length === 0 ? <p className="muted">Nothing logged yet.</p> : <WorkoutDays sets={data.sets} today={data.today} />}
    </div>
  );
}

function Checkins({ businessId, clientId }: { businessId: string; clientId: string }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof fitness.checkins>>["checkins"]>([]);
  useEffect(() => {
    fitness.checkins(businessId, clientId).then((r) => setList(r.checkins)).catch(() => setList([]));
  }, [businessId, clientId]);
  if (!list.length) return null;
  return (
    <section className="card stack" aria-labelledby="checkins-title">
      <h2 id="checkins-title" style={{ margin: 0 }}>Weekly check-ins</h2>
      <ul className="visit-list">
        {list.map((c) => (
          <li key={c.id} className="lines">
            <strong>Week of {shortDate(c.week)}</strong>
            <span>{checkinText(c.answers)}</span>
            {c.answers.note && <span>“{c.answers.note}”</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface PartProps { businessId: string; clientId: string; data: Data; exercises: Exercise[]; onChange: () => Promise<void> }

function PersonProgram({ businessId, clientId, data, exercises, programs, onChange }: PartProps & { programs: SavedProgram[] }) {
  const [choice, setChoice] = useState("");
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const plan = data.plan;
  const name = (x: string) => exercises.find((e) => e.id === x)?.name ?? "Removed exercise";
  async function set(body: Parameters<typeof fitness.setPlan>[2], text: string) {
    setBusy(true);
    setMessage(null);
    try {
      await fitness.setPlan(businessId, clientId, body);
      await onChange();
      setEditing(false);
      setChoice("");
      setMessage({ kind: "success", text });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "That didn't save. Try again." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="person-program">
      <h2 id="person-program" style={{ margin: 0 }}>Program</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {editing && plan ? (
        <ProgramEditor start={plan.program} exercises={exercises} busy={busy} saveLabel="Save for this person" onSave={(p) => void set({ program: p }, "Saved for this person.")} onCancel={() => setEditing(false)} />
      ) : (
        <>
          {plan ? (
            <>
              <p style={{ margin: 0 }}>
                <strong>{plan.program.name}</strong>
                {plan.self && " (they chose it themselves)"}
              </p>
              <details>
                <summary>See the days</summary>
                {plan.program.days.map((d, i) => (
                  <div key={i}>
                    <h3>{d.name}</h3>
                    <ol className="workout-lines">
                      {d.items.map((x) => (
                        <li key={x.exerciseId}>{name(x.exerciseId)}: {x.sets} {x.sets === 1 ? "set" : "sets"}{x.target && ` of ${x.target}`}{x.note && ` (${x.note})`}</li>
                      ))}
                    </ol>
                  </div>
                ))}
              </details>
              <div className="row">
                <button className="btn btn-secondary" type="button" onClick={() => { setMessage(null); setEditing(true); }}>Change it for this person</button>
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => window.confirm("End this program? What they logged stays.") && void set({}, "The program is ended.")}>End program</button>
              </div>
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>Not on a program.</p>
          )}
          {programs.length > 0 ? (
            <>
              <div className="field">
                <label htmlFor="give-program">{plan ? "Give a different program" : "Give a program"}</label>
                <select id="give-program" value={choice} onChange={(e) => setChoice(e.target.value)}>
                  <option value="">Choose a program</option>
                  {programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <button className="btn" style={{ justifySelf: "start" }} type="button" disabled={busy || !choice} onClick={() => void set({ programId: choice }, "They'll see it on their phone.")}>Give program</button>
            </>
          ) : (
            <p style={{ margin: 0 }}><Link to="/workouts/programs">Make a program first</Link></p>
          )}
        </>
      )}
    </section>
  );
}

function LogSession({ businessId, clientId, data, exercises, onChange }: PartProps) {
  const [open, setOpen] = useState(false);
  const day = data.plan ? todaysDay(data.plan.program, data.sets, [], data.today) : null;
  const planned = (day?.items ?? []).filter((i) => exercises.some((e) => e.id === i.exerciseId));
  const [exerciseId, setExerciseId] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const e = exercises.find((x) => x.id === exerciseId);
  const mine = data.sets.filter((s) => s.exerciseId === exerciseId);
  const today = mine.filter((s) => s.day === data.today).reverse();
  const lastDay = mine.find((s) => s.day < data.today)?.day;
  const last = mine.filter((s) => s.day === lastDay).reverse();
  const goal = planned.find((i) => i.exerciseId === exerciseId);

  async function run(work: () => Promise<unknown>, text: string) {
    try {
      await work();
      await onChange();
      setMessage({ kind: "success", text });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "There's no signal, so that didn't save. Tap Save set again in a moment." });
    }
  }
  // The same set tried again after a lost answer keeps its id, so it's never saved twice.
  const trying = useRef<{ key: string; id: string } | null>(null);
  const send = async (set: SetEntry) => {
    const key = exerciseId + JSON.stringify(set);
    if (trying.current?.key !== key) trying.current = { key, id: crypto.randomUUID() };
    await fitness.logSet(businessId, clientId, { id: trying.current.id, exerciseId, at: new Date().toISOString(), set });
    trying.current = null;
  };
  const save = (set: SetEntry) => void run(() => send(set), `Set ${today.length + 1} saved: ${setText(e!.measure, set)}.`);

  if (!open)
    return <button className="btn btn-block" type="button" onClick={() => setOpen(true)}>Log a session</button>;
  return (
    <section className="card stack" aria-labelledby="session-title">
      <h2 id="session-title" style={{ margin: 0 }}>Log a session{day ? `: ${day.name}` : ""}</h2>
      <div className="field">
        <label htmlFor="session-exercise">Exercise</label>
        <select id="session-exercise" value={exerciseId} onChange={(ev) => { setExerciseId(ev.target.value); setMessage(null); }}>
          <option value="">Choose an exercise</option>
          {planned.length > 0 && (
            <optgroup label="In today's program">
              {planned.map((i) => <option key={i.exerciseId} value={i.exerciseId}>{exercises.find((x) => x.id === i.exerciseId)!.name}</option>)}
            </optgroup>
          )}
          <optgroup label={planned.length ? "Everything else" : "Exercises"}>
            {exercises.filter((x) => !planned.some((i) => i.exerciseId === x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </optgroup>
        </select>
      </div>
      {e && (
        <>
          {goal && <p style={{ margin: 0 }}><strong>Program:</strong> {goal.sets} {goal.sets === 1 ? "set" : "sets"}{goal.target && ` of ${goal.target}`}{goal.note && `. ${goal.note}`}</p>}
          <p style={{ margin: 0 }}>{lastDay ? <><strong>Last time</strong> ({longDate(lastDay)}): {last.map((s) => setText(s.measure, s.set)).join(", ")}</> : "First time on this one."}</p>
          {today.length > 0 && (
            <ol className="workout-lines" aria-label="Today's sets">
              {today.map((s, i) => (
                <li key={s.id} className="row" style={{ justifyContent: "space-between" }}>
                  <span>Set {i + 1}: <strong>{setText(s.measure, s.set)}</strong></span>
                  <button className="btn btn-secondary" type="button" onClick={() => void run(() => fitness.removeSet(businessId, clientId, s.id), "Set removed.")}>Remove<span className="visually-hidden"> set {i + 1}</span></button>
                </li>
              ))}
            </ol>
          )}
          <SetForm key={e.id} measure={e.measure} start={(today.at(-1) ?? last[0])?.set} onSave={save} />
        </>
      )}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <button className="btn btn-secondary btn-block" type="button" onClick={() => { setOpen(false); setMessage(null); }}>Done</button>
    </section>
  );
}
