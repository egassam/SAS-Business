import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { CREDIT_KIND_LABELS, CREDIT_MONEY_METHODS, CREDIT_MONEY_METHOD_LABELS, formatCents, formatInvoiceNumber, parseDollars, type CreditMoneyMethod } from "@sas/core";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { credit, type CreditEntry, balancesChanged } from "../lib/pos";
import { Alert } from "./Alert";
import { Field } from "./Field";

type Action = null | "received" | "adjusted" | "paid_back";

/** The client page's account credit: the balance, its history, and adding, correcting or paying it back. */
export function ClientCredit({ businessId, clientId, clientName }: { businessId: string; clientId: string; clientName: string }) {
  const [data, setData] = useState<{ balanceCents: number; canTakeMoney: boolean; canCorrect: boolean; entries: CreditEntry[] } | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<CreditMoneyMethod>("cash");
  const [direction, setDirection] = useState<"add" | "remove">("add");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => {
    credit
      .get(businessId, clientId)
      .then(setData)
      .catch(() => setData(null));
  }, [businessId, clientId]);
  useEffect(load, [load]);
  if (!data) return null;

  function open(a: Action) {
    setAction(action === a ? null : a);
    setAmount("");
    setNote("");
    setDirection("add");
    setMessage(null);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const cents = parseDollars(amount);
    if (!cents) return setMessage({ kind: "error", text: "Enter the amount in dollars, like 50 or 50.00." });
    try {
      if (action === "adjusted") {
        if (!note.trim()) return setMessage({ kind: "error", text: "Say why you're correcting it, for the record." });
        await credit.add(businessId, clientId, { kind: "adjusted", amountCents: direction === "add" ? cents : -cents, note });
        setMessage({ kind: "success", text: `Corrected: ${direction === "add" ? "added" : "took off"} ${formatCents(cents)}.` });
      } else if (action === "received" || action === "paid_back") {
        await credit.add(businessId, clientId, { kind: action, amountCents: cents, method, note });
        setMessage({ kind: "success", text: action === "received" ? `Added ${formatCents(cents)} to ${clientName}'s account.` : `Paid back ${formatCents(cents)} to ${clientName}.` });
      }
      setAction(null);
      load();
      balancesChanged();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  const where = (e: CreditEntry) =>
    e.receiptNumber ? (
      <Link to={`/sales/${e.saleId}`}>receipt #{e.receiptNumber}</Link>
    ) : e.invoiceId ? (
      <Link to={`/invoices/${e.invoiceId}`}>{e.invoiceNumber ? formatInvoiceNumber(e.invoiceNumber) : "invoice"}</Link>
    ) : null;

  return (
    <section className="card stack" aria-labelledby="client-credit-title">
      <h2 id="client-credit-title">Account credit</h2>
      <p style={{ margin: 0 }}>
        <span className="credit-balance">{formatCents(data.balanceCents)}</span> <span className="hint">on {clientName}'s account. Use it to pay at checkout or on an invoice.</span>
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="row">
        {data.canTakeMoney && (
          <button type="button" className="btn btn-secondary" aria-expanded={action === "received"} onClick={() => open("received")}>
            Add credit (paid ahead)
          </button>
        )}
        {data.canCorrect && (
          <button type="button" className="btn btn-secondary" aria-expanded={action === "adjusted"} onClick={() => open("adjusted")}>
            Correct the balance
          </button>
        )}
        {data.canCorrect && data.balanceCents > 0 && (
          <button type="button" className="btn btn-secondary" aria-expanded={action === "paid_back"} onClick={() => open("paid_back")}>
            Pay it back
          </button>
        )}
      </div>
      {action && (
        <form className="stack" onSubmit={save} noValidate aria-label={action === "received" ? "Add credit" : action === "adjusted" ? "Correct the balance" : "Pay credit back"}>
          {action === "adjusted" && (
            <fieldset className="stack" style={{ gap: "0.5rem" }}>
              <legend className="legend">Correction</legend>
              <label className="choice">
                <input type="radio" name="credit-direction" checked={direction === "add"} onChange={() => setDirection("add")} />
                <span>Add to the balance</span>
              </label>
              <label className="choice">
                <input type="radio" name="credit-direction" checked={direction === "remove"} onChange={() => setDirection("remove")} />
                <span>Take off the balance</span>
              </label>
            </fieldset>
          )}
          <Field label="Amount in dollars" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} hint={action === "paid_back" ? `Up to ${formatCents(data.balanceCents)}.` : undefined} />
          {action !== "adjusted" && (
            <div className="field">
              <label htmlFor="credit-method">{action === "received" ? "They paid by" : "Paid back by"}</label>
              <select id="credit-method" value={method} onChange={(e) => setMethod(e.target.value as CreditMoneyMethod)}>
                {CREDIT_MONEY_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {CREDIT_MONEY_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <Field
            label={action === "adjusted" ? "Why (for the record)" : "Note (optional)"}
            hint={action === "adjusted" ? "For example: matching QuickBooks. No health details." : "No health details."}
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            autoComplete="off"
          />
          <div className="row">
            <button type="submit" className="btn">
              {action === "received" ? "Add credit" : action === "adjusted" ? "Save correction" : "Record payback"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setAction(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {data.entries.length > 0 && (
        <details>
          <summary>History ({data.entries.length})</summary>
          <ul className="visit-list" style={{ marginTop: "0.5rem" }}>
            {data.entries.map((e) => (
              <li key={e.id}>
                <strong>{e.amountCents > 0 ? "+" : "−"}{formatCents(Math.abs(e.amountCents))}</strong> · {CREDIT_KIND_LABELS[e.kind]}
                {e.method && ` (${CREDIT_MONEY_METHOD_LABELS[e.method as CreditMoneyMethod] ?? e.method})`}
                {where(e) && <> · {where(e)}</>} · <span className="hint">{shortDate(e.date)}</span>
                {e.note && (
                  <>
                    <br />
                    <span className="hint">{e.note}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
