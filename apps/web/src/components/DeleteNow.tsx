import { useState, type FormEvent } from "react";
import { api, ApiError, type BusinessSummary } from "../lib/api";
import { rememberBusiness } from "../lib/business";
import { useSession } from "../lib/session";
import { Alert } from "./Alert";
import { ReauthFields, reauthReady } from "./ReauthFields";

/**
 * Deletes a closed business for good right away, instead of waiting for its date (owner, 2026-12-19:
 * "Can you remove test studio?"). Owner only, after the password (and the two-step code when it's on).
 */
export function DeleteNow({ business }: { business: BusinessSummary }) {
  const { me, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsCode = !!me?.user.mfaEnabled;

  async function remove(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/businesses/${business.id}/delete-now`, { body: { password, confirm: true, ...(needsCode ? { code } : {}) } });
      // Go on in another business that's open, if there is one.
      const next = me?.businesses.find((b) => b.id !== business.id && !b.closed);
      if (next) rememberBusiness(next.id);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't delete it. Please try again.");
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="delete-now-title">
      <h2 id="delete-now-title">Delete it now</h2>
      <p style={{ margin: 0 }}>Don&rsquo;t want to wait? Delete {business.name} for good today. It leaves your list of businesses.</p>
      {!open ? (
        <div>
          <button className="btn btn-secondary btn-block" type="button" onClick={() => setOpen(true)}>
            Delete {business.name} now
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={remove} noValidate>
          <Alert kind="info">
            This can&rsquo;t be undone. Everything in {business.name} is erased: clients, appointments, notes, sales, books and settings. Download its data first if you want a copy.
          </Alert>
          <p className="muted" style={{ margin: 0 }}>To delete it, confirm it&rsquo;s you.</p>
          <ReauthFields needsCode={needsCode} password={password} setPassword={setPassword} code={code} setCode={setCode} />
          {error && <Alert kind="error">{error}</Alert>}
          <div className="row">
            <button className="btn btn-danger" type="submit" disabled={busy || !reauthReady(needsCode, password, code)}>
              {busy ? "Deleting…" : "Delete for good"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setOpen(false)} disabled={busy}>
              Keep it
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
