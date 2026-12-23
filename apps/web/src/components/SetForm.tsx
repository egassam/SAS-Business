import { useEffect, useState, type FormEvent } from "react";
import { cleanSet, setProblem, type Measure, type SetEntry } from "@sas/core";
import { Field } from "./Field";

export const FIELDS: Record<Measure, Array<{ key: keyof SetEntry; label: string; whole: boolean; optional?: boolean }>> = {
  weight_reps: [{ key: "weight", label: "Weight (pounds)", whole: false }, { key: "reps", label: "Reps", whole: true }],
  reps: [{ key: "reps", label: "Reps", whole: true }],
  seconds: [{ key: "seconds", label: "Seconds", whole: true }],
  cardio: [{ key: "minutes", label: "Minutes", whole: false }, { key: "distance", label: "Miles (optional)", whole: false, optional: true }],
};

/** One set. It starts with the last one's numbers, so the same again is one tap. */
export function SetForm({ measure, start, onSave }: { measure: Measure; start?: SetEntry; onSave: (set: SetEntry) => void }) {
  const fields = FIELDS[measure];
  const [values, setValues] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState(false);
  const starting = JSON.stringify(start ?? {});
  // Last time's numbers can arrive after typing began: what was typed stays.
  useEffect(() => {
    if (typed) return;
    const s = JSON.parse(starting) as SetEntry;
    setValues(Object.fromEntries(FIELDS[measure].map((f) => [f.key, s[f.key] === undefined ? "" : String(s[f.key])])));
  }, [starting, typed, measure]);
  const [error, setError] = useState<string | undefined>();
  function submit(e: FormEvent) {
    e.preventDefault();
    const entry: SetEntry = {};
    for (const f of fields) {
      const t = (values[f.key] ?? "").trim().replace(",", ".");
      if (t) entry[f.key] = Number(t);
    }
    const problem = setProblem(measure, entry);
    setError(problem ?? undefined);
    if (!problem) onSave(cleanSet(measure, entry));
  }
  return (
    <form className="stack" onSubmit={submit} noValidate aria-label="Log a set">
      <div className="set-fields">
        {fields.map((f) => (
          <Field key={f.key} label={f.label} inputMode={f.whole ? "numeric" : "decimal"} autoComplete="off" maxLength={7} value={values[f.key] ?? ""} onChange={(e) => { setTyped(true); setValues({ ...values, [f.key]: e.target.value }); }} aria-invalid={error ? true : undefined} />
        ))}
      </div>
      {error && (
        <p className="error-text" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      <button className="btn btn-block" type="submit">
        Save set
      </button>
    </form>
  );
}
