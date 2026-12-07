import { useEffect, useId, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import { scheduling, type Client } from "../lib/scheduling";
import { Alert } from "./Alert";

/**
 * Merging a duplicate record into this one (owner, 2026-12-07). Everything recorded for the duplicate
 * moves here, contact details this client lacks are filled in, and the duplicate is removed.
 */
export function ClientMerge({ businessId, clientId, clientName, onMerged }: { businessId: string; clientId: string; clientName: string; onMerged: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [others, setOthers] = useState<Client[] | null>(null);
  const [duplicateId, setDuplicateId] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectId = useId();

  useEffect(() => {
    if (!open) return;
    let current = true;
    scheduling
      .clients(businessId)
      .then((r) => current && setOthers(r.clients.filter((c) => c.id !== clientId).sort((a, b) => a.name.localeCompare(b.name))))
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Couldn't load your clients."));
    return () => {
      current = false;
    };
  }, [open, businessId, clientId]);

  const duplicate = others?.find((c) => c.id === duplicateId);

  function reset() {
    setOpen(false);
    setDuplicateId("");
    setUnderstood(false);
    setError(null);
  }

  async function merge(e: FormEvent) {
    e.preventDefault();
    if (!duplicate) return setError("Choose the duplicate record.");
    setBusy(true);
    setError(null);
    try {
      await api(`/api/businesses/${businessId}/clients/${clientId}/merge`, { body: { duplicateId: duplicate.id } });
      reset();
      onMerged(`${duplicate.name} was merged into ${clientName}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't merge. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="client-merge-title">
      <h2 id="client-merge-title">Duplicate record?</h2>
      <p className="hint">
        If this client is in your list twice (for example, an online booking with the name spelled differently), merge the other record into this one.
      </p>
      {!open ? (
        <div>
          <button className="btn btn-secondary" type="button" onClick={() => setOpen(true)}>
            Merge another record into this one…
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={merge} noValidate>
          <div className="field">
            <label htmlFor={selectId}>Duplicate record</label>
            <select id={selectId} value={duplicateId} onChange={(e) => setDuplicateId(e.target.value)} disabled={!others}>
              <option value="">{others ? "Choose a client" : "Loading…"}</option>
              {others?.map((c) => (
                <option key={c.id} value={c.id}>
                  {[c.name, c.phone, c.email].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </div>
          {duplicate && (
            <>
              <p>
                Everything for <strong>{duplicate.name}</strong> (visits, notes, forms, sales, invoices, packages, account credit and prices) moves to{" "}
                <strong>{clientName}</strong>. The name stays {clientName}; a phone, email or birthday {clientName} doesn't have is copied over. Then{" "}
                {duplicate.name} is removed from your list. This can't be undone.
              </p>
              <label className="choice">
                <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                <span>I understand {duplicate.name} is merged for good.</span>
              </label>
            </>
          )}
          {error && <Alert kind="error">{error}</Alert>}
          <div className="row">
            <button className="btn btn-danger" type="submit" disabled={busy || !duplicate || !understood}>
              {busy ? "Merging…" : "Merge records"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={reset}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
