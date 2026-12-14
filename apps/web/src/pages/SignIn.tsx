import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { RememberDevice } from "../components/RememberDevice";
import { SasMark, TAGLINE, Wordmark } from "../components/SasLogo";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

export function SignIn() {
  const { refresh, signedOutReason } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [remember, setRemember] = useState(true);
  const [codeNote, setCodeNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent | null, newCode = false) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/login", { body: { email, password, ...(needCode && !newCode ? { code, remember } : {}) } });
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_code_required") {
        setNeedCode(true);
        setCode("");
        setCodeNote(err.message);
      } else {
        setError(err instanceof ApiError ? err.message : "Could not sign in. Try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="narrow">
      <div className="signin-logo">
        <SasMark size={72} />
        <p className="signin-name">
          <Wordmark />
        </p>
        <p className="signin-tagline">{TAGLINE}</p>
      </div>
      <PageTitle sub="Run your whole business in one place.">Sign in</PageTitle>
      <form className="card stack" onSubmit={submit} noValidate>
        {signedOutReason && <Alert kind="info">{signedOutReason}</Alert>}
        {error && <Alert kind="error">{error}</Alert>}
        <Field label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {needCode && codeNote && <p role="status">{codeNote}</p>}
        {needCode && (
          <Field
            label="6-digit code"
            hint="From the email we just sent. Check your spam folder if it is not there."
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
        )}
        {needCode && <RememberDevice checked={remember} onChange={setRemember} />}
        <button className="btn btn-block" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {needCode && (
          <button className="btn btn-secondary btn-block" type="button" disabled={busy} onClick={() => submit(null, true)}>
            Send a new code
          </button>
        )}
        <p>
          <Link to="/forgot-password">Forgot password?</Link>
        </p>
        <p>
          New to No SAS Business? <Link to="/register">Create an account</Link>
        </p>
      </form>
    </div>
  );
}
