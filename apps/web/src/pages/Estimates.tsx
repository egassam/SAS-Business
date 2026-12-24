import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { ESTIMATE_REMIND_DAYS, ESTIMATE_STATUS_LABELS, ESTIMATE_VALID_DAYS, formatCents, formatEstimateNumber, type EstimateStatus } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { estimates, type EstimateRow } from "../lib/estimates";

export const estimateTitle = (e: { number: number | null }) => (e.number ? formatEstimateNumber(e.number) : "Draft estimate");
export const EstimateBadge = ({ status }: { status: EstimateStatus }) => <span className={`badge${status === "expired" || status === "declined" ? " badge-warn" : ""}`}>{ESTIMATE_STATUS_LABELS[status]}</span>;

const SHOW: Array<{ id: string; label: string; has: EstimateStatus[] | null }> = [
  { id: "open", label: "Open", has: ["draft", "sent", "expired"] },
  { id: "approved", label: "Approved", has: ["approved"] },
  { id: "all", label: "All", has: null },
];

/** Estimates: drafts, those waiting for an answer, and what clients said yes to. */
export function Estimates() {
  const { business } = useCurrentBusiness();
  const [params] = useSearchParams();
  const client = params.get("client") ?? undefined;
  const [show, setShow] = useState(client ? "all" : "open");
  const [rows, setRows] = useState<EstimateRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  const allowed = Boolean(business?.permissions.includes("finance:read") && business.permissions.includes("phi:read"));
  useEffect(() => {
    if (!businessId || !allowed) return;
    let live = true;
    estimates
      .list(businessId, client)
      .then((r) => live && setRows(r))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : "Could not load estimates."));
    return () => {
      live = false;
    };
  }, [businessId, allowed, client]);

  if (!business) return <p role="status">Loading…</p>;
  if (!allowed) {
    return (
      <div className="stack">
        <PageTitle>Estimates</PageTitle>
        <Alert kind="info">Only the owner and managers who can see clients and the books can see estimates.</Alert>
      </div>
    );
  }
  const canWrite = business.permissions.includes("finance:write");
  const has = SHOW.find((s) => s.id === show)!.has;
  const list = rows?.filter((r) => !has || has.includes(r.status));
  return (
    <div className="stack">
      <PageTitle sub={client ? `Estimates for ${rows?.[0]?.clientName ?? "this client"}.` : "Send a price for a job. The client approves it online, then you book it or make the invoice."}>Estimates</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="row">
        {canWrite && (
          <Link className="btn" to={client ? `/estimates/new?client=${client}` : "/estimates/new"}>
            New estimate
          </Link>
        )}
        {client && (
          <Link className="btn btn-secondary" to="/estimates">
            All estimates
          </Link>
        )}
      </div>
      <section className="stack" aria-labelledby="estimate-list-title">
        <h2 id="estimate-list-title">{SHOW.find((s) => s.id === show)!.label}</h2>
        <div className="chip-row" role="group" aria-label="Show">
          {SHOW.map((s) => (
            <button key={s.id} className="chip" aria-pressed={s.id === show} onClick={() => setShow(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
        {!rows && !error && <p role="status">Loading…</p>}
        {list?.length === 0 && <p className="muted">No estimates here yet.</p>}
        {!!list?.length && (
          <ul className="visit-list">
            {list.map((e) => (
              <li key={e.id}>
                <Link className="card more-link" to={`/estimates/${e.id}`}>
                  <span className="row" style={{ justifyContent: "space-between" }}>
                    <strong>
                      {estimateTitle(e)} · {e.clientName}
                    </strong>
                    <EstimateBadge status={e.status} />
                  </span>
                  <span className="hint">
                    {formatCents(e.totalCents)} · {shortDate(e.estimateDate)}
                    {e.status === "sent" ? ` · good through ${shortDate(e.expiresOn)}` : ""}
                    {e.depositPaid ? " · deposit paid" : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {canWrite && !client && <EstimateSettingsCard businessId={business.id} />}
    </div>
  );
}

function EstimateSettingsCard({ businessId }: { businessId: string }) {
  const [s, setS] = useState<{ validDays: number; remindDays: number } | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    estimates.settings(businessId).then(setS).catch(() => setS(null));
  }, [businessId]);
  if (!s) return null;
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await estimates.saveSettings(businessId, { validDays: s!.validDays, remindDays: s!.remindDays });
      setMessage({ kind: "success", text: "Saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    }
  }
  return (
    <form className="card stack" onSubmit={save} aria-labelledby="estimate-settings-title">
      <h2 id="estimate-settings-title">Estimate settings</h2>
      <div className="field">
        <label htmlFor="est-valid">New estimates are good for</label>
        <select id="est-valid" value={s.validDays} onChange={(e) => setS({ ...s, validDays: Number(e.target.value) })}>
          {ESTIMATE_VALID_DAYS.map((d) => (
            <option key={d} value={d}>{d} days</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="est-remind">Remind the client</label>
        <span id="est-remind-hint" className="hint">One friendly email if they haven't answered an estimate you emailed.</span>
        <select id="est-remind" aria-describedby="est-remind-hint" value={s.remindDays} onChange={(e) => setS({ ...s, remindDays: Number(e.target.value) })}>
          {ESTIMATE_REMIND_DAYS.map((d) => (
            <option key={d} value={d}>{d === 0 ? "Don't remind them" : `After ${d} days`}</option>
          ))}
        </select>
      </div>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div>
        <button className="btn btn-secondary" type="submit">Save settings</button>
      </div>
    </form>
  );
}
