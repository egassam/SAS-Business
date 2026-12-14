import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

/** "Forgot password?": emails a link to choose a new one (owner, 2026-12-14). */
export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setFieldError("Enter your email address, like name@example.com.");
      return;
    }
    setFieldError(undefined);
    setBusy(true);
    try {
      const r = await api<{ message: string }>("/api/auth/forgot", { body: { email: email.trim() } });
      setSent(r.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't send the email. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="narrow">
      <PageTitle sub="We'll email you a link to choose a new password.">Forgot password</PageTitle>
      <form className="card stack" onSubmit={submit} noValidate>
        {error && <Alert kind="error">{error}</Alert>}
        {sent && <Alert kind="success">{sent}</Alert>}
        <Field label="Email" type="email" autoComplete="username" required value={email} error={fieldError} onChange={(e) => setEmail(e.target.value)} />
        <button className="btn btn-block" type="submit" disabled={busy}>
          {busy ? "Sending…" : sent ? "Send another link" : "Email me a link"}
        </button>
        <p>
          <Link to="/">Back to sign in</Link>
        </p>
      </form>
    </div>
  );
}

/** The page the emailed link opens: choose a new password. The token stays in the address's # part, never sent to logs. */
export function ResetPassword() {
  const { refresh } = useSession();
  const [token] = useState(() => window.location.hash.slice(1));
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [errors, setErrors] = useState<{ password?: string; again?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  // Take the token out of the address bar, so it isn't left in history.
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const next: { password?: string; again?: string } = {};
    if (password.length < 12) next.password = "Use at least 12 characters.";
    else if (password.length > 128) next.password = "Use at most 128 characters.";
    if (again !== password) next.again = "The two passwords don't match.";
    setErrors(next);
    if (next.password || next.again) return;
    setBusy(true);
    try {
      await api("/api/auth/reset", { body: { token, password } });
      setDone(true);
      await refresh().catch(() => {});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change the password. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="narrow">
        <PageTitle>Choose a new password</PageTitle>
        <Alert kind="error">This link is missing its code. Open the link from the email again, or ask for a new one.</Alert>
        <p>
          <Link to="/forgot-password">Forgot password?</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="narrow">
      <PageTitle sub="You'll be signed out everywhere, then sign in with the new password.">Choose a new password</PageTitle>
      {done ? (
        <div className="card stack">
          <Alert kind="success">Your password was changed. Sign in with your new password.</Alert>
          <p>
            <Link className="btn btn-block" to="/">
              Sign in
            </Link>
          </p>
        </div>
      ) : (
        <form className="card stack" onSubmit={submit} noValidate>
          {error && <Alert kind="error">{error}</Alert>}
          <Field label="New password" hint="At least 12 characters." type="password" autoComplete="new-password" required value={password} error={errors.password} onChange={(e) => setPassword(e.target.value)} />
          <Field label="New password again" type="password" autoComplete="new-password" required value={again} error={errors.again} onChange={(e) => setAgain(e.target.value)} />
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save new password"}
          </button>
          {error && (
            <p>
              <Link to="/forgot-password">Get a new link</Link>
            </p>
          )}
        </form>
      )}
    </div>
  );
}
