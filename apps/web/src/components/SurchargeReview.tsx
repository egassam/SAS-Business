import { useEffect, useRef } from "react";
import { formatCents } from "@sas/core";

export interface SurchargeQuote {
  amountCents: number;
  feeCents: number;
  totalCents: number;
  feeLabel: string;
}

/**
 * The last step on a pay page when the business adds a credit card surcharge: the amount, the
 * surcharge as its own line (credit cards only; zero for debit), and the total, before Pay.
 */
export function SurchargeReview({ itemLabel, quote, busy, onPay, onBack }: { itemLabel: string; quote: SurchargeQuote; busy: boolean; onPay: () => void; onBack: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <section className="card stack" aria-labelledby="pay-review-title">
      <h2 id="pay-review-title" ref={headingRef} tabIndex={-1}>
        Review and pay
      </h2>
      <dl className="totals">
        <div>
          <dt>{itemLabel}</dt>
          <dd>{formatCents(quote.amountCents)}</dd>
        </div>
        {quote.feeCents > 0 && (
          <div>
            <dt>{quote.feeLabel}</dt>
            <dd>{formatCents(quote.feeCents)}</dd>
          </div>
        )}
        <div>
          <dt>
            <strong>Total</strong>
          </dt>
          <dd>
            <strong>{formatCents(quote.totalCents)}</strong>
          </dd>
        </div>
      </dl>
      {quote.feeCents === 0 && <p className="hint">No surcharge: this isn't a credit card.</p>}
      <button className="btn btn-block" type="button" onClick={onPay} disabled={busy}>
        {busy ? "Paying…" : `Pay ${formatCents(quote.totalCents)}`}
      </button>
      <button className="btn btn-secondary btn-block" type="button" onClick={onBack} disabled={busy}>
        Use another card
      </button>
    </section>
  );
}
