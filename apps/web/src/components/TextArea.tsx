import { useId, type ReactNode, type Ref, type TextareaHTMLAttributes } from "react";

/** A labelled multi-line text box with its hint and error tied to it for screen readers. */
export function TextArea({ label, hint, error, id, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: ReactNode; hint?: string; error?: string; ref?: Ref<HTMLTextAreaElement> }) {
  const auto = useId();
  const inputId = id ?? auto;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      {hint && <span id={hintId} className="hint">{hint}</span>}
      <textarea id={inputId} aria-invalid={error ? true : undefined} aria-describedby={[hintId, errorId].filter(Boolean).join(" ") || undefined} {...rest} />
      {error && <span id={errorId} className="error-text">{error}</span>}
    </div>
  );
}
