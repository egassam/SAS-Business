import { useId, type TextareaHTMLAttributes } from "react";

/** A labelled multi-line text box with its hint tied to it for screen readers. */
export function TextArea({ label, hint, id, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string }) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      {hint && <span id={`${inputId}-hint`} className="hint">{hint}</span>}
      <textarea id={inputId} aria-describedby={hint ? `${inputId}-hint` : undefined} {...rest} />
    </div>
  );
}
