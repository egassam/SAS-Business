import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { BALANCES_CHANGED, balances, type ClientBalance as Balance } from "../lib/pos";

/**
 * The client's balance at a glance: what they owe you (unpaid invoices and fees) and
 * what they have in account credit. Loads again when credit or a fee changes.
 */
export function ClientBalance({ businessId, clientId, clientName, canSeeInvoices }: { businessId: string; clientId: string; clientName: string; canSeeInvoices: boolean }) {
  const [b, setB] = useState<Balance | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    balances
      .one(businessId, clientId)
      .then((r) => setB(r.balances[0] ?? null))
      .catch(() => setFailed(true));
  }, [businessId, clientId]);
  useEffect(() => {
    load();
    window.addEventListener(BALANCES_CHANGED, load);
    return () => window.removeEventListener(BALANCES_CHANGED, load);
  }, [load]);

  if (failed) return null;
  const parts = b
    ? [
        b.invoicesOwedCents ? `${formatCents(b.invoicesOwedCents)} on ${b.openInvoices} unpaid invoice${b.openInvoices === 1 ? "" : "s"}` : "",
        b.feesOwedCents ? `${formatCents(b.feesOwedCents)} in unpaid fee${b.openFees === 1 ? "" : "s"}` : "",
        b.laterOwedCents ? `${formatCents(b.laterOwedCents)} on ${b.openLater} card${b.openLater === 1 ? "" : "s"} to charge` : "",
      ].filter(Boolean)
    : [];

  return (
    <section className="card stack balance-card" aria-labelledby="client-balance-title">
      <h2 id="client-balance-title">Balance</h2>
      {!b ? (
        <p role="status">Loading…</p>
      ) : (
        <>
          <dl className="balance-figures">
            <div className={b.owedCents > 0 ? "owes" : undefined}>
              <dt>Owes you</dt>
              <dd>{formatCents(b.owedCents)}</dd>
            </div>
            <div>
              <dt>Account credit</dt>
              <dd>{formatCents(b.creditCents)}</dd>
            </div>
          </dl>
          {parts.length > 0 && <p className="hint" style={{ margin: 0 }}>{parts.join(" and ")}.</p>}
          {b.owedCents === 0 && b.creditCents === 0 && <p className="hint" style={{ margin: 0 }}>{clientName} doesn&rsquo;t owe anything and has no credit.</p>}
          {canSeeInvoices && b.openInvoices > 0 && (
            <div className="row">
              <Link className="btn btn-secondary" to={`/invoices?client=${clientId}`}>
                See unpaid invoices
              </Link>
            </div>
          )}
        </>
      )}
    </section>
  );
}
