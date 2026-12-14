import type { CustomAnswer, CustomQuestion } from "@sas/core";
import { Field } from "./Field";
import { TextArea } from "./TextArea";

/** The owner's own questions on the client's form page. Field ids follow the page's error links. */
export function CustomQuestions({ questions, answers, onChange, errors, fid }: {
  questions: CustomQuestion[];
  answers: Record<string, CustomAnswer>;
  onChange: (id: string, a: CustomAnswer) => void;
  errors: Record<string, string>;
  fid: (id: string) => string;
}) {
  return (
    <>
      {questions.map((q) => {
        const label = q.required ? q.label : `${q.label} (optional)`;
        const err = errors[q.id];
        const errId = `${fid(q.id)}-error`;
        if (q.kind === "short") return <Field key={q.id} id={fid(q.id)} label={label} value={(answers[q.id] as string) ?? ""} maxLength={200} onChange={(e) => onChange(q.id, e.target.value)} error={err} />;
        if (q.kind === "long") return <TextArea key={q.id} id={fid(q.id)} label={label} rows={3} value={(answers[q.id] as string) ?? ""} maxLength={2000} onChange={(e) => onChange(q.id, e.target.value)} error={err} />;
        const choices: Array<[string, CustomAnswer]> = q.kind === "yes_no" ? [["Yes", true], ["No", false]] : q.options.map((o) => [o, o]);
        const many = q.kind === "many";
        const picked = (answers[q.id] as string[] | undefined) ?? [];
        return (
          <fieldset key={q.id} id={fid(q.id)} tabIndex={-1} aria-describedby={err ? errId : undefined}>
            <legend className="legend">{label}</legend>
            {many && <p className="hint" style={{ margin: 0 }}>Check all that apply.</p>}
            <div className="choice-list compact-list">
              {choices.map(([text, v]) => (
                <label key={text} className="choice compact">
                  {many ? (
                    <input type="checkbox" checked={picked.includes(v as string)} onChange={(e) => onChange(q.id, e.target.checked ? [...picked, v as string] : picked.filter((x) => x !== v))} />
                  ) : (
                    <input type="radio" name={`q-${q.id}`} checked={answers[q.id] === v} onChange={() => onChange(q.id, v)} />
                  )}
                  <span>{text}</span>
                </label>
              ))}
            </div>
            {err && (
              <span id={errId} className="error-text">
                {err}
              </span>
            )}
          </fieldset>
        );
      })}
    </>
  );
}
