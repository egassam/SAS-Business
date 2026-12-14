import { useState, type FormEvent } from "react";
import { formatCents, parseDollars } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { Alert } from "./Alert";
import { Field } from "./Field";

export interface PortalPayment {
  leftFeeCents: number;
  leftTotalCents: number;
  feeCents: number;
  surchargeCents: number;
}

/** The card amount for refunding `fees` of the fee: the fee plus its share of the surcharge (the API does the same). */
export function cardAmount(fees: number, p: PortalPayment): number {
  if (fees >= p.leftFeeCents) return p.leftTotalCents;
  return fees + Math.round((fees * p.surchargeCents) / p.feeCents);
}

/**
 * Refund a fee the client paid in the client portal back to their card (owner, 2026-12-14): full or part,
 * the surcharge in proportion; owners and admins.
 */
export function PortalRefund({ businessId, saleId, payment, canRefund, onDone }: { businessId: string; saleId: string; payment: PortalPayment; canRefund: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState((payment.leftFeeCents / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  if (payment.leftTotalCents <= 0 && !message) return null;
  const fees = parseDollars(amount) ?? 0;
  const back = fees > 0 && fees <= payment.leftFeeCents ? cardAmount(fees, payment) : 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!fees) return setFieldError("Enter the amount of the fee to refund.");
    if (fees > payment.leftFeeCents) return setFieldError(`At most ${formatCents(payment.leftFeeCents)}.`);
    setFieldError(undefined);
    setBusy(true);
    try {
      const r = await api<{ refundedCents: number; waived: boolean; emailed: boolean }>(`/api/businesses/${businessId}/sales/${saleId}/refund-portal-payment`, {
        body: { feeCents: fees, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      });
      setMessage({
        kind: "success",
        text:
          `${formatCents(r.refundedCents)} refunded to the client's card through Stripe (it takes 5 to 10 days to reach the card).` +
          (r.waived ? " The fee is marked waived, so it isn't owed again." : "") +
          (r.emailed ? " The client was emailed the updated receipt." : " The receipt email couldn't be sent."),
      });
      setOpen(false);
      onDone();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The refund didn't go through. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack no-print" aria-labelledby="portal-refund-title">
      <h2 id="portal-refund-title">Paid in the client portal</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {payment.leftTotalCents > 0 && (
        <p className="hint" style={{ margin: 0 }}>
          {formatCents(payment.leftTotalCents)} can still go back to the client's card through Stripe
          {payment.surchargeCents > 0 ? `, including ${formatCents(payment.leftTotalCents - payment.leftFeeCents)} of the card surcharge` : ""}.
        </p>
      )}
      {payment.leftTotalCents > 0 && !canRefund && <p className="hint" style={{ margin: 0 }}>An owner or admin can refund it.</p>}
      {payment.leftTotalCents > 0 &&
        canRefund &&
        (open ? (
          <form className="stack" onSubmit={submit} noValidate aria-label="Refund to the client's card">
            <Field
              label="Amount of the fee to refund"
              hint={`Up to ${formatCents(payment.leftFeeCents)}.${payment.surchargeCents > 0 ? " Its share of the card surcharge goes back too." : ""}`}
              inputMode="decimal"
              value={amount}
              error={fieldError}
              onChange={(e) => setAmount(e.target.value)}
            />
            <Field label="Reason (optional)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
            {back > 0 && (
              <p role="status" style={{ margin: 0 }}>
                <strong>{formatCents(back)}</strong> goes back to the card{back === payment.leftTotalCents ? ", and the fee is marked waived" : ""}.
              </p>
            )}
            <div className="row">
              <button className="btn" type="submit" disabled={busy}>
                {busy ? "Refunding…" : back ? `Refund ${formatCents(back)}` : "Refund"}
              </button>
              <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                // Starts at what's left (after a part refund, the rest).
                setAmount((payment.leftFeeCents / 100).toFixed(2));
                setFieldError(undefined);
                setOpen(true);
              }}
            >
              Refund to the client's card
            </button>
          </div>
        ))}
    </section>
  );
}
