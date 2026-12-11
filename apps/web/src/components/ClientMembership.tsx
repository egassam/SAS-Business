import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { memberships, type ClientMembership as Data } from "../lib/memberships";

/** The client's membership on their page: plan, where it stands and what's due, with a link to it. */
export function ClientMembership({ businessId, clientId, canSell }: { businessId: string; clientId: string; canSell: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  useEffect(() => {
    memberships.ofClient(businessId, clientId).then(setData).catch(() => setData(null));
  }, [businessId, clientId]);
  if (!data || (!data.membership && data.dues.length === 0)) return null;
  const m = data.membership;
  const due = data.dues.reduce((t, d) => t + d.cents, 0);
  return (
    <section className="card stack" aria-labelledby="client-membership-title">
      <h2 id="client-membership-title">Membership</h2>
      {m && (
        <p style={{ margin: 0 }}>
          {m.planName} · <span className={m.status === "past_due" || m.status === "stopped" ? "error-text" : undefined}>{m.statusLabel}</span>
          {!m.payer && " · on someone else's membership"}
          {m.discountPercent > 0 && ` · ${m.discountPercent}% member discount`}
        </p>
      )}
      {due > 0 && <p style={{ margin: 0 }}>{formatCents(due)} due.</p>}
      <div className="row">
        {m && (
          <Link className="btn btn-secondary" to={`/memberships/${m.id}`}>
            Open membership
          </Link>
        )}
        {canSell && due > 0 && (
          <Link className="btn btn-secondary" to={`/checkout?clientId=${clientId}&charge=all`}>
            Take payment
          </Link>
        )}
      </div>
    </section>
  );
}
