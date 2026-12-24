import type { ReactNode } from "react";
import { formatCents, formatQuantity } from "@sas/core";

type Line = { id: string; description: string; quantityHundredths: number; unitCents: number; amountCents: number; taxable: boolean };

/** What an estimate is for, with each amount: on the business's copy and the client's page. */
export function EstimateLines({ caption, lines, after }: { caption: string; lines: Line[]; after?: (l: Line) => ReactNode }) {
  return (
    <table>
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">What</th>
          <th scope="col" className="num">Amount</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id}>
            <td>
              <span className="pre-line">{l.description}</span>
              <br />
              <span className="hint">
                {formatQuantity(l.quantityHundredths)} × {formatCents(l.unitCents)}
                {l.taxable && " · taxed"}
              </span>
              {after?.(l)}
            </td>
            <td className="num">{formatCents(l.amountCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function EstimateTotals({ subtotalCents, taxCents, totalCents, taxRateBps, depositCents, depositPaid }: { subtotalCents: number; taxCents: number; totalCents: number; taxRateBps: number; depositCents: number; depositPaid?: boolean }) {
  return (
    <dl className="totals" aria-live="polite">
      {taxCents > 0 && (
        <>
          <dt>Subtotal</dt>
          <dd>{formatCents(subtotalCents)}</dd>
          <dt>Sales tax ({(taxRateBps / 100).toFixed(2)}%)</dt>
          <dd>{formatCents(taxCents)}</dd>
        </>
      )}
      <dt className="total">Total</dt>
      <dd className="total">{formatCents(totalCents)}</dd>
      {depositCents > 0 && (
        <>
          <dt>{depositPaid ? "Deposit paid" : "Deposit to start (part of the total)"}</dt>
          <dd>{formatCents(depositCents)}</dd>
        </>
      )}
    </dl>
  );
}
