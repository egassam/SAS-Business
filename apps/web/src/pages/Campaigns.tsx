import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { BackLink } from "../components/BackLink";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { campaigns as api, type Campaign } from "../lib/campaigns";
import { dayIn, shortDate } from "../lib/dates";

export const STATE_LABELS: Record<Campaign["state"], string> = { draft: "Draft", sending: "Sending", sent: "Sent", cancelled: "Stopped" };

/** Email campaigns: the list, and the mailing address every campaign email shows. */
export function Campaigns() {
  const { business } = useCurrentBusiness();
  const [list, setList] = useState<Campaign[] | null>(null);
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof api.settings>> | null>(null);
  const [address, setAddress] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const businessId = business?.id;
  const allowed = Boolean(business?.permissions.includes("marketing:write") && business.permissions.includes("phi:read"));
  const load = useCallback(() => {
    if (!businessId || !allowed) return;
    // A late answer from an earlier load is dropped, so it can't undo typing.
    let current = true;
    api
      .list(businessId)
      .then((r) => current && setList(r.campaigns))
      .catch((e) => current && setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load campaigns." }));
    api
      .settings(businessId)
      .then((s) => {
        if (!current) return;
        setSettings(s);
        setAddress(s.address || s.suggestedAddress);
      })
      .catch(() => current && setSettings(null));
    return () => {
      current = false;
    };
  }, [businessId, allowed]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!allowed) {
    return (
      <div className="stack">
        <PageTitle>Email campaigns</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can send email campaigns.</Alert>
      </div>
    );
  }

  async function saveAddress(e: FormEvent) {
    e.preventDefault();
    try {
      await api.saveSettings(business!.id, address);
      setMessage({ kind: "success", text: "Mailing address saved. It goes at the bottom of every campaign email." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <div className="stack">
      <BackLink fallback="marketing" />
      <PageTitle sub="Specials, news and &quot;we miss you&quot; emails to your customers, from your own email address.">Email campaigns</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {settings && !settings.emailReady && (
        <Alert kind="info">
          Campaigns are sent from your business email. Set it up first: <Link to="/email">Email and reminders</Link>.
        </Alert>
      )}
      <div>
        <Link className="btn" to="/marketing/campaigns/new">
          New campaign
        </Link>
      </div>

      <section className="stack" aria-labelledby="campaign-list-title">
        <h2 id="campaign-list-title">Your campaigns</h2>
        {!list && !message && <p role="status">Loading…</p>}
        {list && list.length === 0 && <p className="muted">No campaigns yet.</p>}
        {list && list.length > 0 && (
          <ul className="visit-list">
            {list.map((c) => (
              <li key={c.id}>
                <Link className="card more-link" to={`/marketing/campaigns/${c.id}`}>
                  <span className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{c.subject}</strong>
                    <span className="badge">{STATE_LABELS[c.state]}</span>
                  </span>
                  <span className="hint">
                    {c.state === "draft" ? `Started ${shortDate(dayIn(c.createdAt, business?.timezone))}` : `${c.counts.sent} sent${c.counts.waiting ? `, ${c.counts.waiting} to go` : ""}${c.counts.failed ? `, ${c.counts.failed} didn't go through` : ""} · ${shortDate(dayIn(c.startedAt ?? c.createdAt, business?.timezone))}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {settings && (
        <form className="card stack" onSubmit={saveAddress} noValidate aria-labelledby="campaign-address-title">
          <h2 id="campaign-address-title">Your mailing address</h2>
          <TextArea
            label="Mailing address on campaign emails"
            hint="The law (CAN-SPAM) requires a postal address on marketing emails. A PO box is fine."
            rows={3}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <div>
            <button className="btn btn-secondary" type="submit">
              Save address
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
