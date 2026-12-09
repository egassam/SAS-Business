import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { giftRuleText } from "../components/BusinessRules";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { gifts, type GiftCertificate } from "../lib/pos";

/** Every gift certificate and the total still owed on them. */
export function GiftCertificates() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ outstandingCents: number; giftCertificates: GiftCertificate[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (business) gifts.list(business.id).then(setData).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load."));
  }, [business]);
  if (error) return <Alert kind={error ? "error" : "info"}>{error}</Alert>;
  if (!business || !data) return <p role="status">Loading…</p>;

  return (
    <div className="stack">
      <PageTitle sub="Money received for gift certificates is owed to the holders (a liability) until it is used.">Gift certificates</PageTitle>
      <div className="row">
        {business.permissions.includes("sales:write") && (
          <Link className="btn" to="/checkout">
            Sell a gift certificate
          </Link>
        )}
        {business.permissions.includes("business:manage") && (
          <Link className="btn btn-secondary" to="/online-gifts">
            Sell online
          </Link>
        )}
      </div>
      <section className="card" aria-label="Total">
        <dl className="totals">
          <dt className="total">Owed on gift certificates</dt>
          <dd className="total">{formatCents(data.outstandingCents)}</dd>
        </dl>
      </section>
      <section className="card stack" aria-labelledby="gift-expiry-title">
        <h2 id="gift-expiry-title" style={{ margin: 0 }}>
          Expiration
        </h2>
        <p style={{ margin: 0 }}>{giftRuleText(business.state)}</p>
        <p className="hint" style={{ margin: 0 }}>
          {business.permissions.includes("business:manage") ? (
            <>
              Your state is set under <Link to="/branding">Branding</Link>.{" "}
            </>
          ) : null}
          Certificates already sold keep what is printed on them.
        </p>
      </section>
      {data.giftCertificates.length === 0 ? (
        <p className="muted">No gift certificates yet.</p>
      ) : (
        <ul className="visit-list">
          {data.giftCertificates.map((g) => (
            <li key={g.id}>
              <Link className="card more-link" to={`/gift-certificates/${g.id}`}>
                <strong>
                  {g.recipientName} · {formatCents(g.balanceCents)} left of {formatCents(g.initialCents)}
                  {g.voided ? " · void" : g.expired ? " · expired" : ""}
                </strong>
                <span className="hint">
                  Code {g.code} · from {g.fromName} · sold {shortDate(g.createdDate)}
                  {g.expiresOn && !g.voided && (g.expired ? ` · expired ${shortDate(g.expiresOn)} with ${formatCents(g.expiredCents)} left` : ` · expires ${shortDate(g.expiresOn)}`)}
                  {g.deliverMethod === "email" && (g.deliveredAt ? " · emailed" : g.deliverAt ? ` · emails ${new Date(g.deliverAt).toLocaleString()}` : "")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
