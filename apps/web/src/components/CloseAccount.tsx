import { useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";
import { Alert } from "./Alert";
import { ReauthFields, reauthReady } from "./ReauthFields";

/** Close your own account: your name and email are removed and you can't sign in again. */
export function CloseAccount() {
  const { me, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsCode = !!me?.user.mfaEnabled;

  async function close(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/close-account", { body: { password, confirm: true, ...(needsCode ? { code } : {}) } });
      await signOut("Your account is closed. Your name and email were removed.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't close your account. Please try again.");
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="close-account-title">
      <h2 id="close-account-title">Close your account</h2>
      <p>
        Your name and email are removed, you're signed out everywhere, and you can't sign in again. The activity log keeps only an id for what you did.
        If you own a business, close it first; if you're on someone's team, ask the owner to remove you.
      </p>
      {!open ? (
        <div>
          <button className="btn btn-secondary btn-block" type="button" onClick={() => setOpen(true)}>
            Close your account…
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={close} noValidate>
          <ReauthFields needsCode={needsCode} password={password} setPassword={setPassword} code={code} setCode={setCode} />
          <label className="choice">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>I understand my account is closed for good.</span>
          </label>
          {error && <Alert kind="error">{error}</Alert>}
          <div className="row">
            <button className="btn btn-danger" type="submit" disabled={busy || !understood || !reauthReady(needsCode, password, code)}>
              {busy ? "Closing…" : "Close my account"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => { setOpen(false); setPassword(""); setCode(""); setUnderstood(false); setError(null); }}>
              Keep my account
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
