import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import { plan } from "../lib/plan";
import { useSession } from "../lib/session";
import { Alert } from "./Alert";
import { ReauthFields, reauthReady } from "./ReauthFields";

const DAYS = 30;
const longDate = (d: Date) => d.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });

/** Close the business (owner): nobody can use it, and after 30 days everything in it is deleted. */
export function CloseBusiness({ businessId, businessName }: { businessId: string; businessName: string }) {
  const { me, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsCode = !!me?.user.mfaEnabled;
  const deleteOn = longDate(new Date(Date.now() + DAYS * 86_400_000));
  // During the 1-year commitment the business can't be closed (owner, 2026-12-10); the server refuses it too.
  const [committed, setCommitted] = useState<{ until: string; contact: string } | null>(null);
  useEffect(() => {
    plan
      .get(businessId)
      .then((p) => {
        const until = p.term === "intro" && p.introEndsAt && ["active", "past_due"].includes(p.status) && Date.parse(p.introEndsAt) > Date.now() ? p.introEndsAt : null;
        setCommitted(until ? { until, contact: p.contact } : null);
      })
      .catch(() => {});
  }, [businessId]);

  async function close(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/businesses/${businessId}/close`, { body: { password, confirm: true, ...(needsCode ? { code } : {}) } });
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't close the business. Please try again.");
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="close-business-title">
      <h2 id="close-business-title">Close this business</h2>
      <p>
        When you close {businessName}, nobody can use it anymore: online booking, your business page, reminders and email links stop. After {DAYS} days
        everything in it is deleted for good, including clients, notes and forms. Until then you can reopen it, or download its data.
      </p>
      <p className="muted" style={{ margin: 0 }}>
        The activity log is kept for 6 years, as HIPAA requires. It holds only ids and actions, no names or health information.
      </p>
      {committed ? (
        <Alert kind="info">
          {businessName} is in its 1-year commitment, so it can't be closed until {longDate(new Date(committed.until))}. You can still download its data above. To talk about it, email{" "}
          <a href={`mailto:${committed.contact}`}>{committed.contact}</a>.
        </Alert>
      ) : !open ? (
        <div>
          <button className="btn btn-secondary btn-block" type="button" onClick={() => setOpen(true)}>
            Close this business…
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={close} noValidate>
          <Alert kind="info">Download your data first (above) if you need to keep your records. State laws often require keeping client records for years.</Alert>
          <ReauthFields needsCode={needsCode} password={password} setPassword={setPassword} code={code} setCode={setCode} />
          <label className="choice">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>I understand everything in {businessName} will be deleted on {deleteOn} unless I reopen it before then.</span>
          </label>
          {error && <Alert kind="error">{error}</Alert>}
          <div className="row">
            <button className="btn btn-danger" type="submit" disabled={busy || !understood || !reauthReady(needsCode, password, code)}>
              {busy ? "Closing…" : "Close business"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => { setOpen(false); setPassword(""); setCode(""); setUnderstood(false); setError(null); }}>
              Keep it open
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
