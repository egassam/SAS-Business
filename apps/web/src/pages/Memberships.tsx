import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents, type MemberStatus } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { memberships, type FreezeRequest, type MembershipRow } from "../lib/memberships";

const FILTERS: Array<{ id: string; label: string; match: (s: MemberStatus) => boolean }> = [
  { id: "current", label: "Current", match: (s) => s !== "ended" },
  { id: "behind", label: "Behind on payments", match: (s) => s === "past_due" || s === "stopped" },
  { id: "frozen", label: "Frozen", match: (s) => s === "frozen" },
  { id: "ended", label: "Ended", match: (s) => s === "ended" },
];

/** Memberships (owner, 2026-12-11): who's a member, who's behind, and the way to sign up, check in, plans and settings. */
export function Memberships() {
  const { business } = useCurrentBusiness();
  const [rows, setRows] = useState<MembershipRow[] | null>(null);
  const [hasPlans, setHasPlans] = useState(true);
  const [filter, setFilter] = useState("current");
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<FreezeRequest[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const perms = business?.permissions ?? [];
  const owner = perms.includes("business:manage");
  const sells = perms.includes("sales:write");

  useEffect(() => {
    if (!business) return;
    memberships
      .list(business.id)
      .then((r) => setRows(r.memberships))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load memberships."));
    memberships
      .plans(business.id)
      .then((r) => setHasPlans(r.plans.some((p) => p.active)))
      .catch(() => {});
    memberships
      .freezeRequests(business.id)
      .then((r) => setRequests(r.requests))
      .catch(() => setRequests([]));
  }, [business, tick]);

  async function answer(r: FreezeRequest, a: "approve" | "decline") {
    if (!business) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await memberships.answerFreeze(business.id, r.id, a);
      setNote(`${a === "approve" ? "Approved" : "Declined"} ${r.name}'s freeze.${res.emailed ? " They were emailed the answer." : " They have no email on file, so let them know."}`);
      setTick((t) => t + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!business) return null;
  const f = FILTERS.find((x) => x.id === filter)!;
  const shown = rows?.filter((r) => f.match(r.status)) ?? [];
  const behind = rows?.filter((r) => r.status === "past_due" || r.status === "stopped") ?? [];
  const owed = behind.reduce((t, r) => t + r.dueCents, 0);

  return (
    <div className="stack">
      <PageTitle>Memberships</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!hasPlans && (
        <Alert kind="info">
          {owner ? (
            <>
              Start by making a plan. <Link to="/memberships/plans">Make a membership plan</Link>
            </>
          ) : (
            "The owner hasn't made a membership plan yet."
          )}
        </Alert>
      )}
      <div className="row">
        {sells && (
          <Link className="btn" to="/check-in">
            Check in members
          </Link>
        )}
        {sells && hasPlans && (
          <Link className="btn btn-secondary" to="/memberships/new">
            Sign up a member
          </Link>
        )}
        {owner && (
          <Link className="btn btn-secondary" to="/memberships/plans">
            Plans
          </Link>
        )}
        <Link className="btn btn-secondary" to="/memberships/settings">
          {owner ? "Settings and waiver" : "Waiver"}
        </Link>
        {sells && (
          <Link className="btn btn-secondary" to="/memberships/join-link">
            Join page and QR sign
          </Link>
        )}
        <Link className="btn btn-secondary" to="/classes">
          Group classes
        </Link>
        {["owner", "admin", "manager"].includes(business?.role ?? "") && (
          <Link className="btn btn-secondary" to="/member-reports">
            Member reports
          </Link>
        )}
      </div>
      {note && <Alert kind="success">{note}</Alert>}

      {sells && requests.length > 0 && (
        <section className="card stack" aria-labelledby="ms-freeze">
          <h2 id="ms-freeze">Asked to freeze ({requests.length})</h2>
          <ul className="plain-list stack">
            {requests.map((r) => (
              <li key={r.id} className="stack" style={{ gap: "0.25rem" }}>
                <span>
                  <Link to={`/memberships/${r.accountId}`}>{r.name}</Link>: {shortDate(r.from)} to {shortDate(r.until)}
                </span>
                {r.reason && <span className="hint">“{r.reason}”</span>}
                <div className="row">
                  <button type="button" className="btn" disabled={busy} onClick={() => answer(r, "approve")}>
                    Approve<span className="visually-hidden"> {r.name}'s freeze</span>
                  </button>
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => answer(r, "decline")}>
                    Decline<span className="visually-hidden"> {r.name}'s freeze</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {behind.length > 0 && (
        <p role="status">
          <strong>{behind.length}</strong> member{behind.length === 1 ? " is" : "s are"} behind, owing {formatCents(owed)} in all.
        </p>
      )}

      <div className="field">
        <label htmlFor="ms-filter">Show</label>
        <select id="ms-filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {FILTERS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label} ({rows?.filter((r) => x.match(r.status)).length ?? 0})
            </option>
          ))}
        </select>
      </div>

      {!rows ? (
        <p role="status">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="muted">No memberships here.</p>
      ) : (
        <ul className="visit-list" aria-label={`${f.label} memberships`}>
          {shown.map((r) => (
            <li key={r.id}>
              <Link className="card more-link" to={`/memberships/${r.id}`}>
                <strong>{r.name}</strong>
                <span>
                  {r.planName}
                  {r.people > 1 ? ` · ${r.people} people` : ""} · <span className={r.status === "stopped" || r.status === "past_due" ? "error-text" : undefined}>{r.statusLabel}</span>
                </span>
                <span className="hint">
                  {r.dueCents > 0 ? `Owes ${formatCents(r.dueCents)}${r.oldestDue ? ` since ${shortDate(r.oldestDue)}` : ""}` : "Paid up"}
                  {r.endsOn ? ` · ${r.status === "ended" ? "Ended" : "Ends"} ${shortDate(r.endsOn)}` : r.nextBill ? ` · Next due ${shortDate(r.nextBill)}` : ""}
                  {r.frozenUntil ? ` · Frozen until ${shortDate(r.frozenUntil)}` : ""}
                  {r.payment === "card" ? " · Card on file" : ""}
                  {r.freezeAsked ? " · Asked to freeze" : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
