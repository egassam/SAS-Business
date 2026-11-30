import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { packages, type ClientPackage } from "../lib/pos";

/** Every open package: sessions left and what is owed (the prepaid liability). */
export function PackagesReport() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ totalCents: number; sessionsLeft: number; packages: ClientPackage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (business) packages.outstanding(business.id).then(setData).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load."));
  }, [business]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <PageTitle sub="Money received for sessions clients have not used yet. It is owed to them (a short-term liability) until they use or are refunded for those sessions.">
        Packages report
      </PageTitle>
      <section className="card" aria-label="Total">
        <dl className="totals">
          <dt>Open packages</dt>
          <dd>{data.packages.length}</dd>
          <dt>Sessions left</dt>
          <dd>{data.sessionsLeft}</dd>
          <dt className="total">Prepaid balance owed to clients</dt>
          <dd className="total">{formatCents(data.totalCents)}</dd>
        </dl>
      </section>
      {data.packages.length === 0 ? (
        <p className="muted">No open packages.</p>
      ) : (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Open packages">
          <table>
            <caption className="visually-hidden">Open packages by client</caption>
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Package</th>
                <th scope="col" className="num">
                  Sessions left
                </th>
                <th scope="col" className="num">
                  Owed
                </th>
              </tr>
            </thead>
            <tbody>
              {data.packages.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/clients/${p.clientId}`}>{p.clientName}</Link>
                  </td>
                  <td>{p.name}</td>
                  <td className="num">
                    {p.sessionsLeft} of {p.sessionsTotal}
                  </td>
                  <td className="num">{formatCents(p.valueLeftCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
