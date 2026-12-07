import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { Field } from "./Field";

/** "Confirm it's you": the password, and an emailed two-step code when two-step sign-in is on. */
export function ReauthFields(props: { needsCode: boolean; password: string; setPassword: (v: string) => void; code: string; setCode: (v: string) => void }) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function emailCode() {
    setBusy(true);
    try {
      const r = await api<{ sentTo: string | null }>("/api/auth/mfa/code", { body: {} });
      setNote(r.sentTo ? `We emailed a code to ${r.sentTo}. It works for 10 minutes.` : null);
    } catch (err) {
      setNote(err instanceof ApiError ? err.message : "The code was not sent. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Field label="Your password" type="password" autoComplete="current-password" value={props.password} onChange={(e) => props.setPassword(e.target.value)} />
      {props.needsCode && (
        <>
          <button className="btn btn-secondary" type="button" onClick={emailCode} disabled={busy}>
            {note ? "Email me a new code" : "Email me a code"}
          </button>
          {note && <p role="status">{note}</p>}
          <Field
            label="Two-step code"
            hint="The 6-digit code from the email."
            inputMode="numeric"
            autoComplete="one-time-code"
            value={props.code}
            onChange={(e) => props.setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </>
      )}
    </>
  );
}

/** Whether the fields are filled in enough to send. */
export const reauthReady = (needsCode: boolean, password: string, code: string) => password.length > 0 && (!needsCode || code.length === 6);
