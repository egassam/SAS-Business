import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { NotesToFinish } from "../components/NotesToFinish";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { notes } from "../lib/notes";

/** Notes to finish (owner, 2026-12-20): opened from the home screen card. A reminder in the app only, no email (owner, 2026-12-21). */
export function NotesToFinishPage() {
  const { business } = useCurrentBusiness();
  const [version, setVersion] = useState(0);
  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <PageTitle sub="Your visits of the last two weeks without a signed SOAP note, a finished visit form or attendance">Notes to finish</PageTitle>
      {business.permissions.includes("notes:write") ? <NotesToFinish key={version} businessId={business.id} /> : <p>SOAP notes and visit forms are written by providers.</p>}
      {business.permissions.includes("business:manage") && <StartDate businessId={business.id} onSaved={() => setVersion((v) => v + 1)} />}
    </div>
  );
}

/** The owner's start date for notes: visits before it never count here (someone moving from another app). */
function StartDate({ businessId, onSaved }: { businessId: string; onSaved: () => void }) {
  const [date, setDate] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    notes.startDate(businessId).then((r) => setDate(r.date)).catch(() => {});
  }, [businessId]);
  if (date === null) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await notes.saveStartDate(businessId, date!);
      setMessage({ kind: "success", text: `Saved. Visits before ${longDate(date!)} aren't counted.` });
      onSaved();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Couldn't save. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={save} aria-labelledby="notes-start">
      <h2 id="notes-start">When notes start</h2>
      <div className="field">
        <label htmlFor="notes-start-date">Count visits from</label>
        <input id="notes-start-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} aria-describedby="notes-start-hint" />
        <p className="hint" id="notes-start-hint">
          Visits before this day never show as notes to finish, for everyone here. Useful when you moved from another app. The list goes back two weeks at most.
        </p>
      </div>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <button className="btn btn-secondary" disabled={busy}>
        {busy ? "Saving…" : "Save start date"}
      </button>
    </form>
  );
}
