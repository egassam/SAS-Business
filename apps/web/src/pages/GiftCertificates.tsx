import { useEffect, useState } from "react";
import { Link } from "react-router";
import { GIFT_MIN_EXPIRE_YEARS, formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { gifts, type GiftCertificate } from "../lib/pos";

/** Every gift certificate and the total still owed on them. */
export function GiftCertificates() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ outstandingCents: number; expireYears: number | null; giftCertificates: GiftCertificate[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    if (business) gifts.list(business.id).then(setData).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load."));
  }, [business]);
  if (error) return <Alert kind={error ? "error" : "info"}>{error}</Alert>;
  if (!business || !data) return <p role="status">Loading…</p>;

  async function chooseExpiry(years: number | null) {
    setExpiry(null);
    const was = data!.expireYears;
    setData((d) => (d ? { ...d, expireYears: years } : d));
    try {
      const r = await gifts.setExpiry(business!.id, years);
      setData((d) => (d ? { ...d, expireYears: r.expireYears } : d));
      setExpiry({
        kind: "success",
        text: r.expireYears
          ? `Saved. Gift certificates sold from now on expire ${r.expireYears} years after purchase; the date is printed on each one. Ones already sold keep what is printed on them.`
          : "Saved. Gift certificates sold from now on do not expire.",
      });
    } catch (e) {
      setData((d) => (d ? { ...d, expireYears: was } : d));
      setExpiry({ kind: "error", text: e instanceof ApiError ? e.message : "Could not save." });
    }
  }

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
      {business.permissions.includes("business:manage") && (
        <section className="card stack" aria-labelledby="gift-expiry-title">
          <h2 id="gift-expiry-title" style={{ margin: 0 }}>
            Expiration
          </h2>
          <fieldset>
            <legend className="legend">Gift certificates sold from now on</legend>
            <div className="method-grid">
              <label className="choice compact">
                <input type="radio" name="gift-expiry" checked={!data.expireYears} onChange={() => chooseExpiry(null)} />
                <span>Never expire</span>
              </label>
              <label className="choice compact">
                <input type="radio" name="gift-expiry" checked={data.expireYears === GIFT_MIN_EXPIRE_YEARS} onChange={() => chooseExpiry(GIFT_MIN_EXPIRE_YEARS)} />
                <span>Expire {GIFT_MIN_EXPIRE_YEARS} years after purchase</span>
              </label>
            </div>
          </fieldset>
          <p className="hint" style={{ margin: 0 }}>
            Federal law and Kansas allow an expiration date no sooner than {GIFT_MIN_EXPIRE_YEARS} years after purchase, printed on the certificate. Some states (such as California)
            don't allow expiration dates at all; check your state's rules. Certificates already sold keep what is printed on them. What is left on an expired certificate counts as
            kept (income) on its last day.
          </p>
          {expiry && <Alert kind={expiry.kind}>{expiry.text}</Alert>}
        </section>
      )}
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
