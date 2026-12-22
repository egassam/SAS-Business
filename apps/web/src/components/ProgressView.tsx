import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BODY_MEASURES, BODY_MEASURE_LABELS, WORKOUT_KEEP_DAYS, bestText, bodyProblem, bodyText, bodyUnit, goalPercent, goalText, type BodyEntry, type BodyMeasure } from "@sas/core";
import { ApiError, downloadFile } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";
import { preparePhoto } from "../lib/designs";
import type { Exercise, Progress, ProgressApi } from "../lib/workouts";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { TrendLine } from "./TrendLine";

const say = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof TypeError ? "There's no signal right now. Please try again in a moment." : e instanceof Error ? e.message : "That didn't work. Try again.");
type Run = (work: () => Promise<unknown>, text: string) => Promise<boolean>;
interface Part { at: ProgressApi; data: Progress; mine: boolean; run: Run; busy: boolean }

/**
 * Personal bests, goals, measurements and photos (owner, 2026-12-22): the person's own view (`mine`), and their
 * trainer's or the owner's. `reload` changes when there's something new to read.
 */
export function ProgressView({ at, exercises, mine, businessName, reload }: { at: ProgressApi; exercises: Exercise[]; mine: boolean; businessName?: string; reload?: number }) {
  const [data, setData] = useState<Progress | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const base = at.base;
  const latest = useRef(at);
  latest.current = at;
  const load = useCallback(async () => setData(await latest.current.get()), []);
  useEffect(() => {
    load().catch((e) => setMessage({ kind: "error", text: say(e) }));
  }, [load, base, reload]);
  const run: Run = async (work, text) => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      await load();
      if (text) setMessage({ kind: "success", text });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: say(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!data) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>;
  const part = { at, data, mine, run, busy };
  return (
    <>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {mine && data.keptUntil && (
        <Alert kind="info">
          Your membership isn't active, so you can look and download but not add. {businessName ?? "The gym"} keeps this until {longDate(data.keptUntil)}, then it's deleted. It picks up again if you come back.
        </Alert>
      )}
      <Goals {...part} exercises={exercises} />
      <Bests {...part} />
      <Body {...part} />
      <Photos {...part} />
      {mine && (
        <section className="stack" aria-labelledby="download-title">
          <h2 id="download-title" style={{ margin: 0 }}>Download</h2>
          <p style={{ margin: 0 }}>Everything here except photos, as a file that opens in a spreadsheet. If you stop being a member, it's kept for {WORKOUT_KEEP_DAYS === 365 ? "a year" : `${WORKOUT_KEEP_DAYS} days`}.</p>
          <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => void run(() => downloadFile(`${at.base}/download`, "workouts.csv"), "Downloaded.")}>
            Download my workouts
          </button>
        </section>
      )}
    </>
  );
}

function Goals({ at, data, mine, run, busy, exercises }: Part & { exercises: Exercise[] }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"lift" | "own">("own");
  const [text, setText] = useState("");
  const [exerciseId, setExerciseId] = useState("");
  const [weight, setWeight] = useState("");
  const [by, setBy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const lifts = exercises.filter((e) => e.measure === "weight_reps");
  async function add(e: FormEvent) {
    e.preventDefault();
    const n = Number(weight.replace(",", "."));
    const problem = kind === "own" ? (text.trim() ? null : "Write the goal.") : !exerciseId ? "Choose an exercise." : n >= 1 && n <= 2000 ? null : "Enter the weight, from 1 to 2,000 pounds.";
    setError(problem);
    if (problem) return;
    if (await run(() => at.addGoal(kind === "own" ? { kind, text: text.trim(), by: by || null } : { kind, exerciseId, weight: n, by: by || null }), "Goal added.")) {
      setOpen(false);
      setText("");
      setWeight("");
      setBy("");
    }
  }
  return (
    <section className="card stack" aria-labelledby="goals-title">
      <h2 id="goals-title" style={{ margin: 0 }}>Goals</h2>
      {data.goals.length === 0 && <p className="muted" style={{ margin: 0 }}>No goals yet.</p>}
      <ul className="visit-list">
        {data.goals.map(({ id, goal, reachedOn }) => {
          const pct = goalPercent(goal, data.bests);
          const name = goalText(goal);
          return (
            <li key={id} className="stack" style={{ gap: "0.4rem" }}>
              <span>
                <strong>{name}</strong>
                {goal.by && !reachedOn && ` by ${shortDate(goal.by)}`}
                {reachedOn ? ` (reached ${shortDate(reachedOn)})` : pct === 100 ? " (reached!)" : ""}
              </span>
              {pct !== null && !reachedOn && (
                <>
                  <div className="goal-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
                  <span className="muted">{pct}% of the way, from the best so far</span>
                </>
              )}
              <div className="row">
                {data.canAdd && (
                  <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void run(() => at.markGoal(id, !reachedOn), reachedOn ? "Goal opened again." : "Goal reached. Well done!")}>
                    {reachedOn ? "Not reached yet" : "Mark reached"}<span className="visually-hidden"> {name}</span>
                  </button>
                )}
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => window.confirm("Remove this goal?") && void run(() => at.removeGoal(id), "Goal removed.")}>
                  Remove<span className="visually-hidden"> {name}</span>
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {data.canAdd && !open && <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" onClick={() => setOpen(true)}>Add a goal</button>}
      {open && (
        <form className="stack" onSubmit={add} noValidate aria-label="Add a goal">
          <fieldset>
            <legend className="legend">Kind of goal</legend>
            <div className="choice-list compact-list">
              <label className="choice compact"><input type="radio" name="goal-kind" checked={kind === "own"} onChange={() => setKind("own")} /><span>In words</span></label>
              {lifts.length > 0 && <label className="choice compact"><input type="radio" name="goal-kind" checked={kind === "lift"} onChange={() => setKind("lift")} /><span>A weight to lift (follows the logged sets)</span></label>}
            </div>
          </fieldset>
          {kind === "own" ? (
            <Field label="Goal" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
          ) : (
            <div className="set-fields">
              <div className="field">
                <label htmlFor="goal-exercise">Exercise</label>
                <select id="goal-exercise" value={exerciseId} onChange={(e) => setExerciseId(e.target.value)}>
                  <option value="">Choose an exercise</option>
                  {lifts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </div>
              <Field label="Pounds" inputMode="decimal" maxLength={7} value={weight} onChange={(e) => setWeight(e.target.value)} />
            </div>
          )}
          <Field label="By (optional)" type="date" min={data.today} value={by} onChange={(e) => setBy(e.target.value)} />
          {error && <p className="error-text" role="alert" style={{ margin: 0 }}>{error}</p>}
          <button className="btn btn-block" type="submit" disabled={busy}>Save goal</button>
          <button className="btn btn-secondary btn-block" type="button" onClick={() => setOpen(false)}>Cancel</button>
        </form>
      )}
    </section>
  );
}

function Bests({ data }: Part) {
  return (
    <section className="card stack" aria-labelledby="bests-title">
      <h2 id="bests-title" style={{ margin: 0 }}>Personal bests</h2>
      {data.bests.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>They show here once sets are logged.</p>
      ) : (
        <ul className="visit-list">
          {data.bests.map((b) => (
            <li key={b.exerciseId} className="stack" style={{ gap: "0.35rem" }}>
              <span><strong>{b.name}</strong>: {bestText(b)} <span className="muted">({shortDate(b.day)})</span></span>
              {b.points.length > 1 && (
                <details>
                  <summary>See how it went<span className="visually-hidden"> for {b.name}</span></summary>
                  <div style={{ marginTop: "0.5rem" }}><TrendLine label={b.name} unit={b.unit} points={b.points} /></div>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Asked once before the first measurement or photo. */
function AskAge({ at, mine, run, busy }: Part) {
  return (
    <>
      <p style={{ margin: 0 }}>{mine ? "Measurements and photos are only for people 18 or older." : "Only for people 18 or older. Are they?"}</p>
      <div className="row">
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void run(() => at.age(true), "")}>{mine ? "I'm 18 or older" : "They're 18 or older"}</button>
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void run(() => at.age(false), "")}>{mine ? "I'm under 18" : "They're under 18"}</button>
      </div>
    </>
  );
}

function Body(part: Part) {
  const { at, data, run, busy } = part;
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(data.today);
  const [values, setValues] = useState<Partial<Record<BodyMeasure, string>>>({});
  const [error, setError] = useState<string | null>(null);
  if (data.body === "minor" || (data.body === "ask" && !data.canAdd)) return null;
  async function save(e: FormEvent) {
    e.preventDefault();
    const entry: BodyEntry = {};
    for (const m of BODY_MEASURES) if (values[m]?.trim()) entry[m] = Number(values[m]!.replace(",", "."));
    const problem = !day ? "Choose a date." : day > data.today ? "Choose today or an earlier day." : bodyProblem(entry);
    setError(problem);
    if (problem) return;
    if (await run(() => at.addMeasure(day, entry), "Measurements saved.")) {
      setOpen(false);
      setValues({});
      setDay(data.today);
    }
  }
  // The newest number of a day wins, so each day is one point.
  const series = BODY_MEASURES.map((m) => {
    const days = new Map<string, number>();
    for (const x of [...data.measures].reverse()) if (x.body[m] !== undefined) days.set(x.day, x.body[m]!);
    return { m, points: [...days].map(([d, value]) => ({ day: d, value })) };
  }).filter((s) => s.points.length > 1);
  return (
    <section className="card stack" aria-labelledby="body-title">
      <h2 id="body-title" style={{ margin: 0 }}>Body measurements</h2>
      {data.body === "ask" ? (
        <AskAge {...part} />
      ) : (
        <>
          {data.measures.length === 0 && <p className="muted" style={{ margin: 0 }}>Nothing yet.</p>}
          {series.map((s) => (
            <div key={s.m}>
              <h3 style={{ margin: "0 0 0.35rem" }}>{BODY_MEASURE_LABELS[s.m]}</h3>
              <TrendLine label={BODY_MEASURE_LABELS[s.m]} unit={bodyUnit(s.m)} points={s.points} />
            </div>
          ))}
          {data.measures.length > 0 && (
            <details open={series.length === 0}>
              <summary>Every entry</summary>
              <ul className="visit-list" style={{ marginTop: "0.5rem" }}>
                {data.measures.map((x) => (
                  <li key={x.id} className="row" style={{ justifyContent: "space-between" }}>
                    <span>{shortDate(x.day)}: {bodyText(x.body)}{x.byTrainer && <span className="hint"> (added by a trainer)</span>}</span>
                    <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => window.confirm("Remove these measurements?") && void run(() => at.removeMeasure(x.id), "Removed.")}>Remove<span className="visually-hidden"> {shortDate(x.day)}</span></button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {data.canAdd && !open && <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" onClick={() => setOpen(true)}>Add measurements</button>}
          {open && (
            <form className="stack" onSubmit={save} noValidate aria-label="Add measurements">
              <p className="hint" style={{ margin: 0 }}>Fill in only the ones you want.</p>
              <Field label="Date" type="date" max={data.today} value={day} onChange={(e) => setDay(e.target.value)} />
              <div className="set-fields">
                {BODY_MEASURES.map((m) => (
                  <Field key={m} label={`${BODY_MEASURE_LABELS[m]} (${m === "weight" ? "pounds" : "inches"})`} inputMode="decimal" maxLength={7} value={values[m] ?? ""} onChange={(e) => setValues({ ...values, [m]: e.target.value })} />
                ))}
              </div>
              {error && <p className="error-text" role="alert" style={{ margin: 0 }}>{error}</p>}
              <button className="btn btn-block" type="submit" disabled={busy}>Save measurements</button>
              <button className="btn btn-secondary btn-block" type="button" onClick={() => setOpen(false)}>Cancel</button>
            </form>
          )}
        </>
      )}
    </section>
  );
}

function Photos(part: Part) {
  const { at, data, mine, run, busy } = part;
  const file = useRef<HTMLInputElement>(null);
  /** Shown ticked right away; back to what's saved once the answer is in (or if it didn't save). */
  const [picked, setPicked] = useState<{ id: string; sees: boolean } | null>(null);
  async function share(id: string, name: string, sees: boolean) {
    if (busy) return;
    setPicked({ id, sees });
    await run(() => at.sharePhotos(data.viewers.filter((v) => (v.userId === id ? sees : v.sees)).map((v) => v.userId)), sees ? `${name} can see your photos.` : `${name} can't see your photos.`);
    setPicked(null);
  }
  // Under 18, or not asked yet (it's asked under Body measurements): nothing here.
  if (data.body !== "ok") return null;
  if (!mine && !data.photosOpen)
    return (
      <section className="card stack" aria-labelledby="photos-title">
        <h2 id="photos-title" style={{ margin: 0 }}>Progress photos</h2>
        <p className="muted" style={{ margin: 0 }}>Private. They choose who sees their photos, from their own phone.</p>
      </section>
    );
  return (
    <section className="card stack" aria-labelledby="photos-title">
      <h2 id="photos-title" style={{ margin: 0 }}>Progress photos</h2>
      {mine && (
        <fieldset>
          <legend className="legend">Who else sees your photos</legend>
          <span className="hint">Nobody, unless you choose them. You can change this any time.</span>
          <div className="choice-list compact-list">
            {data.viewers.map((v) => (
              <label key={v.userId} className="choice compact">
                <input type="checkbox" checked={picked?.id === v.userId ? picked.sees : v.sees} onChange={(e) => void share(v.userId, v.name, e.target.checked)} />
                <span>{v.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {data.photos.length === 0 && <p className="muted" style={{ margin: 0 }}>No photos yet.</p>}
      <ul className="progress-photos">
        {data.photos.map((p, i) => (
          <li key={p.id} className="stack" style={{ gap: "0.4rem" }}>
            <img src={`${at.base}/photos/${p.id}`} alt={`Progress photo ${data.photos.length - i}, ${shortDate(p.day)}`} loading="lazy" />
            <span>{shortDate(p.day)}</span>
            {mine && (
              <div className="row">
                <a className="btn btn-secondary" href={`${at.base}/photos/${p.id}`} download={`progress-${p.day}.jpg`}>Save<span className="visually-hidden"> photo {data.photos.length - i}</span></a>
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => window.confirm("Delete this photo for good?") && void run(() => at.removePhoto(p.id), "Photo deleted.")}>Delete<span className="visually-hidden"> photo {data.photos.length - i}</span></button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {mine && data.canAdd && (
        <>
          <input
            ref={file}
            type="file"
            accept="image/*"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Choose a progress photo"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void run(async () => at.addPhoto((await preparePhoto(f)).image), "Photo added.");
            }}
          />
          <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" disabled={busy} onClick={() => file.current?.click()}>Add a photo</button>
        </>
      )}
    </section>
  );
}
