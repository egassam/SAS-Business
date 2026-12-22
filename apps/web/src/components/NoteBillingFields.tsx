import { useState } from "react";
import { EMPTY_NOTE_BILLING, MAX_DIAGNOSES, formatDiagnosis, isDiagnosisCode, type NoteBilling } from "@sas/core";
import { Field } from "./Field";

export interface BillingChoices {
  codes: Array<{ id: string; code: string; modifiers: string[]; label: string }>;
  insured: boolean;
}
export const serviceText = (s: { code: string; modifiers: string[]; label: string }) => [[s.code, ...s.modifiers].join(" "), s.label].filter(Boolean).join(", ");

/** What the provider picks for the insurance claim while writing the note (owner, 2026-12-22). They always choose. */
export function NoteBillingFields({ value, choices, onChange }: { value: NoteBilling | undefined; choices: BillingChoices; onChange: (v: NoteBilling) => void }) {
  const v = value ?? EMPTY_NOTE_BILLING;
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  function add() {
    // Several at once, split by commas or spaces, as on the claim.
    const codes = [...new Set(typed.split(/[\s,;]+/).filter(Boolean).map(formatDiagnosis))];
    if (!codes.length) return setError("Type a diagnosis code first.");
    const bad = codes.find((c) => !isDiagnosisCode(c));
    if (bad) return setError(`"${bad}" doesn't look like an ICD-10 code, like M54.50.`);
    const next = [...new Set([...v.diagnoses, ...codes])];
    if (next.length > MAX_DIAGNOSES) return setError(`A claim holds up to ${MAX_DIAGNOSES} diagnosis codes.`);
    onChange({ ...v, diagnoses: next });
    setTyped("");
    setError(null);
    setSaid(`Added ${codes.join(", ")}.`);
  }
  // A code picked earlier that the practice has since removed still shows, so it can be unticked.
  const codes = [...choices.codes, ...v.services.filter((s) => !choices.codes.some((c) => c.id === s.id))];
  return (
    <fieldset className="card stack">
      <legend className="legend">For the insurance claim (optional)</legend>
      <p className="hint" style={{ margin: 0 }}>
        {choices.insured ? "Signing this note makes a draft claim with what you pick here. You check it before it's sent." : "This client has no insurance on file yet, so signing won't make a claim. What you pick is kept for when they do."}
      </p>
      <div className="stack" style={{ gap: "0.5rem" }}>
        <Field
          label="Diagnosis codes (ICD-10)"
          hint="For example M54.50. The first one is the main one."
          autoComplete="off"
          autoCapitalize="characters"
          value={typed}
          error={error ?? undefined}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={add}>Add diagnosis</button>
        <p role="status" className="visually-hidden">{said}</p>
        {v.diagnoses.length > 0 && (
          <ul className="visit-list" aria-label="Diagnoses picked">
            {v.diagnoses.map((d) => (
              <li key={d} className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                <strong>{d}</strong>
                <button type="button" className="btn btn-secondary" onClick={() => { onChange({ ...v, diagnoses: v.diagnoses.filter((x) => x !== d) }); setSaid(`Removed ${d}.`); }}>Remove<span className="visually-hidden"> {d}</span></button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {codes.length > 0 ? (
        <fieldset>
          <legend className="legend">What you did</legend>
          <div className="choice-list">
            {codes.map((c) => (
              <label key={c.id} className="choice compact">
                <input
                  type="checkbox"
                  checked={v.services.some((s) => s.id === c.id)}
                  onChange={(e) => onChange({ ...v, services: e.target.checked ? [...v.services, { id: c.id, code: c.code, modifiers: c.modifiers, label: c.label }] : v.services.filter((s) => s.id !== c.id) })}
                />
                <span>{serviceText(c)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="hint" style={{ margin: 0 }}>Add your procedure codes under More, Insurance billing, to pick them here.</p>
      )}
    </fieldset>
  );
}
