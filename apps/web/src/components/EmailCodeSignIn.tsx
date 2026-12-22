import { useState, type FormEvent } from "react";
import { ApiError } from "../lib/api";
import { Alert } from "./Alert";
import { Field } from "./Field";

/** Email, then the 6-digit code sent to it. */
export function EmailCodeSignIn({ business, sendCode, signIn }: { business: string; sendCode: (email: string) => Promise<{ sentTo: string }>; signIn: (email: string, code: string) => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "There's no signal right now. Please try again in a moment.");
    } finally {
      setBusy(false);
    }
  }
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setEmailError("Enter your email address, like name@example.com.");
    setEmailError(undefined);
    void run(async () => {
      setSentTo((await sendCode(email.trim())).sentTo);
      setCode("");
    });
  };
  return (
    <>
      {error && <Alert kind="error">{error}</Alert>}
      {!sentTo ? (
        <form className="stack" onSubmit={send} noValidate>
          <Field label="Email" type="email" inputMode="email" autoComplete="email" hint={`The one ${business} has for you.`} value={email} onChange={(e) => setEmail(e.target.value)} error={emailError} />
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Sending…" : "Email me a code"}
          </button>
        </form>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => signIn(email.trim(), code));
          }}
        >
          <p role="status">
            If {sentTo} is the email {business} has for you, we've sent a 6-digit code. It works for 10 minutes. Check your spam folder if it isn't there.
          </p>
          <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <button className="btn btn-block" type="submit" disabled={busy || code.length !== 6}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <div className="row">
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => send()}>
              Send a new code
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => { setSentTo(null); setError(null); }}>
              Use a different email
            </button>
          </div>
        </form>
      )}
    </>
  );
}
