import { Field } from "./Field";

/** "Confirm it's you": the password, and the two-step code when it is on. */
export function ReauthFields(props: { needsCode: boolean; password: string; setPassword: (v: string) => void; code: string; setCode: (v: string) => void }) {
  return (
    <>
      <Field label="Your password" type="password" autoComplete="current-password" value={props.password} onChange={(e) => props.setPassword(e.target.value)} />
      {props.needsCode && (
        <Field
          label="Two-step code"
          hint="The 6-digit code from your authenticator app."
          inputMode="numeric"
          autoComplete="one-time-code"
          value={props.code}
          onChange={(e) => props.setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        />
      )}
    </>
  );
}

/** Whether the fields are filled in enough to send. */
export const reauthReady = (needsCode: boolean, password: string, code: string) => password.length > 0 && (!needsCode || code.length === 6);
