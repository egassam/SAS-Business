import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AD_STATUSES, adGoal, formatCents, type AdNumbers } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { ads as adsApi, type AdSummary } from "../lib/ads";

const statusLabel = (s: string) => AD_STATUSES.find((x) => x.id === s)?.label ?? s;

/** Ads: make one, post it yourself or run it as a paid ad, and see what each brings in. */
export function Ads() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ ads: AdSummary[]; totals: AdNumbers; bookingPath: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    adsApi
      .list(business.id)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load ads."));
  }, [business]);

  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <Link to="/marketing">← Marketing</Link>
      <PageTitle sub="Post an ad yourself for free, or run it as a paid ad on Facebook, Instagram or Google.">Ads</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && (
        <>
          {!data.bookingPath && (
            <Alert kind="info">
              Turn on <Link to="/online-booking">online booking</Link> so people who see your ad can book right away, and so the app can count the bookings each ad brings in.
            </Alert>
          )}
          <div>
            <Link className="btn" to="/marketing/ads/new">
              Make an ad
            </Link>
          </div>
          {data.ads.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              No ads yet. Each ad gets its own link, so you can see how many bookings and new clients it brings in, and what each one cost.
            </p>
          ) : (
            <>
              <ul className="visit-list">
                {data.ads.map((a) => (
                  <li key={a.id}>
                    <Link className="card more-link" to={`/marketing/ads/${a.id}`}>
                      <strong>
                        {a.name} · {statusLabel(a.status)}
                      </strong>
                      <span className="hint">
                        {adGoal(a.goal).label} · {a.numbers.bookings} {a.numbers.bookings === 1 ? "booking" : "bookings"}, {a.numbers.newClients} new {a.numbers.newClients === 1 ? "client" : "clients"}
                        {a.numbers.spendCents > 0 && ` · ${formatCents(a.numbers.spendCents)} spent`}
                        {a.numbers.costPerNewClientCents !== null && ` · ${formatCents(a.numbers.costPerNewClientCents)} per new client`}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="hint" style={{ margin: 0 }}>
                All ads: {formatCents(data.totals.spendCents)} spent, {data.totals.bookings} bookings, {data.totals.newClients} new clients, {formatCents(data.totals.salesCents)} in sales from those visits.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
