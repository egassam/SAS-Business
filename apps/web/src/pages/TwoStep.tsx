import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { RememberDevice } from "../components/RememberDevice";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

/** Turns on two-step sign-in: a 6-digit code is emailed each time you sign in. */
export function TwoStep() {
  const { me, refresh } = useSession();
  const [params] = useSearchParams();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<{ text: string; needsEmail: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function sendCode() {
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ sentTo: string }>("/api/auth/mfa/setup", { body: {} });
      setSentTo(r.sentTo);
    } catch (err) {
      setError({ text: err instanceof ApiError ? err.message : "The code was not sent. Try again.", needsEmail: err instanceof ApiError && err.code === "email_not_set_up" });
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/auth/mfa/enable", { body: { code, remember } });
      setDone(true);
      await refresh();
    } catch (err) {
      setError({ text: err instanceof ApiError ? err.message : "That did not work. Try again.", needsEmail: false });
    }
  }

  if (done || me?.user.mfaEnabled) {
    return (
      <div className="narrow">
        <PageTitle>Two-step sign-in is on</PageTitle>
        <div className="stack">
          <Alert kind="success">Your account is protected. Each time you sign in, we email you a 6-digit code to enter after your password.</Alert>
          {params.get("next") === "import" ? (
            <Link className="btn" to="/import">Next: bring your information over</Link>
          ) : (
            <Link className="btn" to="/">Go to your dashboard</Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="narrow">
      <PageTitle sub={params.get("setup") ? "Your business handles health information, so this is required." : "Adds an emailed code to every sign-in."}>
        Turn on two-step sign-in
      </PageTitle>
      <form className="card stack" onSubmit={submit} noValidate>
        {error && (
          <Alert kind="error">
            {error.text} {error.needsEmail && <Link to="/email">Set up email</Link>}
          </Alert>
        )}
        <p>
          Each time you sign in, we email a 6-digit code to {me ? <strong>{me.user.email}</strong> : "your email address"}. You type it after your password.
          Keep that mailbox safe: turn on two-step sign-in for it too.
        </p>
        {!sentTo ? (
          <button className="btn" type="button" onClick={sendCode} disabled={busy}>
            {busy ? "Sending…" : "Email me a code"}
          </button>
        ) : (
          <>
            <p role="status">We emailed a code to {sentTo}. It works for 10 minutes. Check your spam folder if it is not there.</p>
            <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            <RememberDevice checked={remember} onChange={setRemember} />
            <button className="btn" type="submit" disabled={code.length !== 6}>
              Turn on two-step sign-in
            </button>
            <button className="btn btn-secondary" type="button" onClick={sendCode} disabled={busy}>
              Send a new code
            </button>
          </>
        )}
      </form>
    </div>
  );
}
