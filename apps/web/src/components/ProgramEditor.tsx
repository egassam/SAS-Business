import { useState, type FormEvent, type ReactNode } from "react";
import { PROGRAM_MAX_DAYS, PROGRAM_MAX_ITEMS, type Program, type ProgramDay, type ProgramItem } from "@sas/core";
import type { Exercise } from "../lib/workouts";
import { Alert } from "./Alert";
import { Field } from "./Field";

export const EMPTY_PROGRAM: Program = { name: "", about: "", days: [{ name: "Day 1", items: [] }] };

/** Builds or changes a program: its days, and each day's exercises in order. */
export function ProgramEditor({ start, exercises, saveLabel, busy, onSave, onCancel, extra }: { start: Program; exercises: Exercise[]; saveLabel: string; busy: boolean; onSave: (p: Program) => void; onCancel?: () => void; extra?: ReactNode }) {
  const [p, setP] = useState<Program>(start);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const nameOf = (id: string) => exercises.find((e) => e.id === id)?.name ?? "Removed exercise";
  const setDay = (d: number, next: Partial<ProgramDay>) => setP({ ...p, days: p.days.map((x, i) => (i === d ? { ...x, ...next } : x)) });
  const setItem = (d: number, n: number, next: Partial<ProgramItem>) => setDay(d, { items: p.days[d]!.items.map((x, i) => (i === n ? { ...x, ...next } : x)) });
  function move(d: number, n: number, by: number) {
    const items = [...p.days[d]!.items];
    [items[n], items[n + by]] = [items[n + by]!, items[n]!];
    setDay(d, { items });
    setSaid(`${nameOf(items[n + by]!.exerciseId)} moved to number ${n + by + 1}.`);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const empty = p.days.find((d) => !d.items.length);
    const gone = p.days.flatMap((d) => d.items).some((i) => !exercises.some((x) => x.id === i.exerciseId));
    const badSets = p.days.flatMap((d) => d.items).some((i) => !Number.isInteger(i.sets) || i.sets < 1 || i.sets > 20);
    const problem = !p.name.trim() ? "Enter the program's name." : empty ? `Add at least one exercise to ${empty.name || "each day"}.` : gone ? "Take out the removed exercise." : badSets ? "Sets are from 1 to 20." : null;
    setError(problem);
    if (!problem) onSave(p);
  }
  return (
    <form className="stack" onSubmit={submit} noValidate aria-label="Program">
      <Field label="Program name" maxLength={80} value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
      <div className="field">
        <label htmlFor="program-about">How to use it (optional)</label>
        <textarea id="program-about" rows={2} maxLength={500} value={p.about} onChange={(e) => setP({ ...p, about: e.target.value })} />
      </div>
      <p role="status" className="visually-hidden">{said}</p>
      {p.days.map((d, di) => {
        const label = d.name || `Day ${di + 1}`;
        return (
          <fieldset key={di} className="card stack">
            <legend className="legend">{label}</legend>
            <Field label="Day name" maxLength={40} value={d.name} onChange={(e) => setDay(di, { name: e.target.value })} />
            {d.items.map((i, n) => (
              <div key={i.exerciseId} role="group" aria-label={nameOf(i.exerciseId)} className="stack" style={{ gap: "0.5rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
                <strong>{n + 1}. {nameOf(i.exerciseId)}</strong>
                <div className="set-fields">
                  <Field label="Sets" inputMode="numeric" maxLength={2} value={i.sets || ""} onChange={(e) => setItem(di, n, { sets: Number(e.target.value.replace(/\D/g, "")) })} />
                  <Field label="Aim for" maxLength={40} placeholder="8 to 12 reps" value={i.target} onChange={(e) => setItem(di, n, { target: e.target.value })} />
                </div>
                <Field label="Tip (optional)" maxLength={200} value={i.note} onChange={(e) => setItem(di, n, { note: e.target.value })} />
                <div className="row">
                  <button className="btn btn-secondary" type="button" disabled={n === 0} onClick={() => move(di, n, -1)}>Move up<span className="visually-hidden"> {nameOf(i.exerciseId)}</span></button>
                  <button className="btn btn-secondary" type="button" disabled={n === d.items.length - 1} onClick={() => move(di, n, 1)}>Move down<span className="visually-hidden"> {nameOf(i.exerciseId)}</span></button>
                  <button className="btn btn-secondary" type="button" onClick={() => { setDay(di, { items: d.items.filter((_, x) => x !== n) }); setSaid(`${nameOf(i.exerciseId)} taken out.`); }}>Take out<span className="visually-hidden"> {nameOf(i.exerciseId)}</span></button>
                </div>
              </div>
            ))}
            {d.items.length < PROGRAM_MAX_ITEMS && (
              <div className="field">
                <label htmlFor={`add-${di}`}>Add an exercise to {label}</label>
                <select
                  id={`add-${di}`}
                  value=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    setDay(di, { items: [...d.items, { exerciseId: e.target.value, sets: 3, target: "", note: "" }] });
                    setSaid(`${nameOf(e.target.value)} added to ${label}.`);
                  }}
                >
                  <option value="">Choose an exercise</option>
                  {exercises.filter((x) => !d.items.some((i) => i.exerciseId === x.id)).map((x) => (
                    <option key={x.id} value={x.id}>{x.name}</option>
                  ))}
                </select>
              </div>
            )}
            {p.days.length > 1 && (
              <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" onClick={() => setP({ ...p, days: p.days.filter((_, i) => i !== di) })}>Remove {label}</button>
            )}
          </fieldset>
        );
      })}
      {p.days.length < PROGRAM_MAX_DAYS && (
        <button className="btn btn-secondary" style={{ justifySelf: "start" }} type="button" onClick={() => setP({ ...p, days: [...p.days, { name: `Day ${p.days.length + 1}`, items: [] }] })}>Add a day</button>
      )}
      {extra}
      {error && <Alert kind="error">{error}</Alert>}
      <button className="btn btn-block" type="submit" disabled={busy}>{busy ? "Saving…" : saveLabel}</button>
      {onCancel && <button className="btn btn-secondary btn-block" type="button" onClick={onCancel}>Cancel</button>}
    </form>
  );
}
