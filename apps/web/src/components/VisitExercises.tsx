import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { MEASURES, MEASURE_LABELS, VISIT_MAX_EXERCISES, VISIT_MAX_SETS, setText, type Measure, type SetEntry, type VisitExercise, type VisitSet } from "@sas/core";
import type { TrainingVisitForm } from "../lib/training";
import { shortDate } from "../lib/dates";
import { Field } from "./Field";
import { FIELDS } from "./SetForm";

type Draft = NonNullable<TrainingVisitForm["draft"]>;

/** A box for a number that may be left empty. What's typed stays as typed; only a real number is passed on. */
export function NumberBox({ label, value, onChange, whole }: { label: React.ReactNode; value: number | undefined; onChange: (v: number | undefined) => void; whole?: boolean }) {
  const [text, setText_] = useState(value === undefined ? "" : String(value));
  const sent = useRef(value);
  useEffect(() => {
    if (value === sent.current) return; // our own change coming back
    sent.current = value;
    setText_(value === undefined ? "" : String(value));
  }, [value]);
  return (
    <Field
      label={label} inputMode={whole ? "numeric" : "decimal"} autoComplete="off" maxLength={7} value={text}
      onChange={(e) => {
        setText_(e.target.value);
        const t = e.target.value.trim().replace(",", ".");
        const n = t && Number.isFinite(Number(t)) ? Number(t) : undefined;
        sent.current = n;
        onChange(n);
      }}
    />
  );
}

/**
 * The exercises of a visit (owner, 2026-12-23): each set starts with last time's numbers and counts once it's marked done, by its box, by
 * changing a number, or all at once.
 */
export function VisitExercises({ exercises, onChange, draft }: { exercises: VisitExercise[]; onChange: (v: VisitExercise[]) => void; draft: Draft }) {
  const [said, setSaid] = useState("");
  const addRef = useRef<HTMLSelectElement & HTMLInputElement>(null);
  const change = (i: number, part: Partial<VisitExercise>) => onChange(exercises.map((e, j) => (j === i ? { ...e, ...part } : e)));
  const newSet = (set: SetEntry): VisitSet => ({ id: crypto.randomUUID(), done: false, set: { ...set } });
  return (
    <div className="stack">
      {exercises.map((e, i) => {
        const last = e.exerciseId ? draft.lastTimes[e.exerciseId] : undefined;
        const setAt = (k: number, part: Partial<VisitSet>) => change(i, { sets: e.sets.map((s, j) => (j === k ? { ...s, ...part } : s)) });
        return (
          <section key={`${e.exerciseId ?? e.name}-${i}`} className="visit-exercise stack" aria-label={e.name}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>{e.name}</h3>
              <button
                type="button" className="btn btn-secondary"
                onClick={() => {
                  onChange(exercises.filter((_, j) => j !== i));
                  setSaid(`${e.name} taken off.`);
                  addRef.current?.focus();
                }}
              >
                Take off<span className="visually-hidden"> {e.name}</span>
              </button>
            </div>
            {(e.plan || last) && (
              <p className="hint" style={{ margin: 0 }}>
                {e.plan && <>Plan: {e.plan}{/[.!?]$/.test(e.plan) ? "" : "."} </>}
                {last && <>Last time ({shortDate(last.day)}): {last.sets.map((s) => setText(e.measure, s)).join(", ")}.</>}
              </p>
            )}
            {e.sets.map((s, k) => (
              <div key={s.id} className="visit-set">
                <div className="visit-set-name">
                  <strong>Set {k + 1}</strong>
                  <label className="choice compact">
                    <input type="checkbox" checked={s.done} onChange={(x) => setAt(k, { done: x.target.checked })} />
                    <span>Done<span className="visually-hidden">{`, ${e.name}, set ${k + 1}`}</span></span>
                  </label>
                </div>
                {FIELDS[e.measure].map((f) => (
                  <NumberBox
                    key={f.key} whole={f.whole} value={s.set[f.key]}
                    label={<>{f.label}<span className="visually-hidden">{`, ${e.name}, set ${k + 1}`}</span></>}
                    onChange={(n) => {
                      const set = { ...s.set, [f.key]: n };
                      if (n === undefined) delete set[f.key];
                      setAt(k, { set, done: true });
                    }}
                  />
                ))}
              </div>
            ))}
            <div className="row">
              {e.sets.some((s) => !s.done) && (
                <button type="button" className="btn btn-secondary" onClick={() => { change(i, { sets: e.sets.map((s) => ({ ...s, done: true })) }); setSaid(`All sets of ${e.name} marked done.`); }}>
                  All done<span className="visually-hidden">: {e.name}</span>
                </button>
              )}
              {e.sets.length < VISIT_MAX_SETS && (
                <button type="button" className="btn btn-secondary" onClick={() => { change(i, { sets: [...e.sets, newSet(e.sets.at(-1)?.set ?? {})] }); setSaid(`Set ${e.sets.length + 1} added to ${e.name}.`); }}>
                  Add a set<span className="visually-hidden"> to {e.name}</span>
                </button>
              )}
              {e.sets.length > 1 && (
                <button type="button" className="btn btn-secondary" onClick={() => { change(i, { sets: e.sets.slice(0, -1) }); setSaid(`Set ${e.sets.length} of ${e.name} taken off.`); }}>
                  Take off the last set<span className="visually-hidden"> of {e.name}</span>
                </button>
              )}
            </div>
          </section>
        );
      })}
      {exercises.length < VISIT_MAX_EXERCISES && (
        <AddExercise
          draft={draft} have={exercises} selectRef={addRef}
          onAdd={(e) => {
            const before = e.exerciseId ? draft.lastTimes[e.exerciseId]?.sets : undefined;
            onChange([...exercises, { ...e, plan: "", sets: (before?.length ? before : [{}]).map(newSet) }]);
            setSaid(`${e.name} added.`);
          }}
        />
      )}
      <p role="status" className="hint" style={{ margin: 0, minHeight: "1.2em" }}>{said}</p>
    </div>
  );
}

const OTHER = "other";
function AddExercise({ draft, have, selectRef, onAdd }: { draft: Draft; have: VisitExercise[]; selectRef: RefObject<(HTMLSelectElement & HTMLInputElement) | null>; onAdd: (e: Pick<VisitExercise, "exerciseId" | "name" | "measure">) => void }) {
  const list = draft.exercises.filter((x) => !have.some((e) => e.exerciseId === x.id));
  const [pick, setPick] = useState("");
  const [name, setName] = useState("");
  const [measure, setMeasure] = useState<Measure>("weight_reps");
  const [error, setError] = useState<string>();
  const typed = pick === OTHER || !list.length;
  function add() {
    const listed = list.find((x) => x.id === pick);
    if (!typed && !listed) return setError("Choose an exercise.");
    if (typed && !name.trim()) return setError("Type the exercise's name.");
    onAdd(listed && !typed ? { exerciseId: listed.id, name: listed.name, measure: listed.measure } : { exerciseId: null, name: name.trim(), measure });
    setPick("");
    setName("");
    setError(undefined);
  }
  // Enter adds the exercise; it never finishes or sends the form.
  const enter = (e: FormEvent & { key?: string }) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    add();
  };
  return (
    <div className="stack">
      {list.length > 0 && (
        <div className="field">
          <label htmlFor="visit-exercise">Add an exercise</label>
          <select id="visit-exercise" ref={selectRef} value={pick} onChange={(e) => { setPick(e.target.value); setError(undefined); }} aria-describedby={error ? "visit-exercise-error" : undefined}>
            <option value="">Choose from your list</option>
            {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            <option value={OTHER}>Something else</option>
          </select>
        </div>
      )}
      {typed && (
        <>
          <Field label={list.length ? "Name" : "Add an exercise"} ref={list.length ? undefined : selectRef} hint={list.length ? "Kept on this form only. To follow it in Workouts, add it to your exercise list." : undefined} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={enter} />
          <div className="field">
            <label htmlFor="visit-measure">What to write down</label>
            <select id="visit-measure" value={measure} onChange={(e) => setMeasure(e.target.value as Measure)}>
              {MEASURES.map((m) => <option key={m} value={m}>{MEASURE_LABELS[m]}</option>)}
            </select>
          </div>
        </>
      )}
      {error && <p id="visit-exercise-error" role="alert" className="error-text" style={{ margin: 0 }}>{error}</p>}
      <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={add}>Add exercise</button>
    </div>
  );
}
