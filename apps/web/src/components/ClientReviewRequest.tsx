import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { Alert } from "./Alert";

interface ReviewState {
  off: boolean;
  lastAsked: string | null;
  autoOn: boolean;
  blocked: string | null;
  canSend: boolean;
}

/**
 * Reviews on the client's page (owner, 2026-12-20): when they were last asked, "Don't ask this
 * client for reviews", and an "Ask for a review" button that sends the review email now.
 */
export function ClientReviewRequest({ businessId, clientId, clientName, canEdit }: { businessId: string; clientId: string; clientName: string; canEdit: boolean }) {
  const [state, setState] = useState<ReviewState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const url = `/api/businesses/${businessId}/clients/${clientId}/review-request`;
  const first = clientName.split(" ")[0];

  useEffect(() => {
    api<ReviewState>(url).then(setState).catch(() => setState(null));
  }, [url]);

  if (!state) return null;

  async function setOff(off: boolean) {
    setMessage(null);
    const before = state!;
    setState({ ...before, off });
    try {
      await api(url, { method: "PUT", body: { off } });
      setState(await api<ReviewState>(url));
    } catch (err) {
      setState(before);
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function ask() {
    setBusy(true);
    setMessage(null);
    try {
      await api(url, { method: "POST", body: {} });
      setState(await api<ReviewState>(url));
      setMessage({ kind: "success", text: `Review request sent to ${first}.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not send the review request." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="review-request-title">
      <h2 id="review-request-title" style={{ margin: 0 }}>
        Reviews
      </h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p style={{ margin: 0 }}>
        {state.lastAsked ? `Last asked for a review on ${longDate(state.lastAsked)}.` : "Not asked for a review yet."}
        <span className="hint" style={{ display: "block" }}>
          {state.autoOn ? (
            "Automatic review requests are on: the day after a visit, at most once every 6 months."
          ) : (
            <>
              Automatic review requests are off (<Link to="/retention">Customer retention, Automatic emails</Link>).
            </>
          )}
        </span>
      </p>
      {canEdit && (
        <label className="choice">
          <input type="checkbox" checked={state.off} onChange={(e) => setOff(e.target.checked)} aria-describedby="review-off-hint" />
          <span>
            <strong>Don't ask this client for reviews</strong>
            <span className="hint" id="review-off-hint">
              No automatic review emails, and the button below won't send.
            </span>
          </span>
        </label>
      )}
      {state.canSend &&
        (state.blocked ? (
          <p className="hint" style={{ margin: 0 }}>
            Can't ask right now: {state.blocked}
          </p>
        ) : (
          <div>
            <button type="button" className="btn btn-secondary" onClick={ask} disabled={busy}>
              {busy ? "Sending…" : "Ask for a review"}
            </button>
          </div>
        ))}
    </section>
  );
}
