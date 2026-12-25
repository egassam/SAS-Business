import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { PAYMENT_METHOD_LABELS, formatCents, type PaymentMethod } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { ApiError } from "../lib/api";
import { books, type LeftOutSale } from "../lib/books";
import { addDays, shortDate } from "../lib/dates";

const KEEP: Record<NonNullable<LeftOutSale["keep"]>, string> = {
  package: "Sold or used a package",
  gift: "Sold or used a gift certificate",
  credit: "Used or earned account credit",
  deposit: "Has a booking deposit",
  later: "Card to charge later",
  reconciled: "On a reconciled bank statement",
};
const count = (n: number) => `${n} ${n === 1 ? "sale" : "sales"}`;
const total = (rows: LeftOutSale[]) => formatCents(rows.reduce((t, r) => t + r.totalCents - r.refundedCents, 0));

/** Sales already in the business's other books (QuickBooks): left out here so nothing counts twice, and put back if needed. */
export function LeftOutSalesView({ businessId, today, booksStart }: { businessId: string; today: string; booksStart: string | null }) {
  // The month before the books start here, once they have; this month until then.
  const last = booksStart && booksStart <= today ? addDays(booksStart, -1) : today;
  const [from, setFrom] = useState(`${last.slice(0, 7)}-01`);
  const [to, setTo] = useState(last);
  const [shown, setShown] = useState<{ from: string; to: string; sales: LeftOutSale[] } | null>(null);
  const [asking, setAsking] = useState<"out" | "back" | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const errText = (e: unknown, other: string) => (e instanceof ApiError ? e.message : other);

  async function show(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setAsking(null);
    if (!from || !to) return setMessage({ kind: "error", text: "Choose both days." });
    setBusy(true);
    try {
      setShown({ from, to, sales: (await books.leftOutSales(businessId, from, to)).sales });
    } catch (err) {
      setShown(null);
      setMessage({ kind: "error", text: errText(err, "Could not load the sales.") });
    } finally {
      setBusy(false);
    }
  }

  async function change(rows: LeftOutSale[], leaveOut: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      await books.leaveOutSales(businessId, leaveOut, rows.map((r) => r.id));
      setMessage({ kind: "success", text: leaveOut ? `${count(rows.length)} left out of your books and reports here. The receipts are still on your clients' records.` : `${count(rows.length)} put back in your books and reports.` });
      setAsking(null);
      setShown({ ...shown!, sales: (await books.leftOutSales(businessId, shown!.from, shown!.to)).sales });
    } catch (err) {
      setMessage({ kind: "error", text: errText(err, "Nothing was changed. Try again.") });
    } finally {
      setBusy(false);
    }
  }

  const out = shown?.sales.filter((s) => s.leftOut) ?? [];
  const can = shown?.sales.filter((s) => !s.leftOut && !s.keep) ?? [];
  const kept = shown?.sales.filter((s) => !s.leftOut && s.keep) ?? [];
  const days = shown ? `${shortDate(shown.from)} to ${shortDate(shown.to)}` : "";

  const list = (rows: LeftOutSale[]) => (
    <ul className="visit-list">
      {rows.map((s) => (
        <li key={s.id}>
          <Link className="card more-link" to={`/sales/${s.id}`}>
            <strong>
              #{s.receiptNumber} · {formatCents(s.totalCents)}
              {s.refundedCents > 0 && ` (refunded ${formatCents(s.refundedCents)})`}
            </strong>
            <span className="hint">
              {[shortDate(s.date), s.methods.map((m) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m).join(" + "), !s.leftOut && s.keep ? KEEP[s.keep] : null].filter(Boolean).join(" · ")}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
  const ask = (which: "out" | "back", rows: LeftOutSale[]) =>
    asking === which ? (
      <div className="card stack" role="group" aria-label={which === "out" ? "Leave these sales out?" : "Put these sales back?"}>
        <p style={{ margin: 0 }}>
          {which === "out"
            ? `Leave out ${count(rows.length)}, ${total(rows)}, from ${days}? They stop counting in your books and reports here, tips and sales tax included. You can put them back.`
            : `Put back ${count(rows.length)}, ${total(rows)}, from ${days}? They count in your books and reports here again.`}
        </p>
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => void change(rows, which === "out")}>
            {busy ? "Saving…" : which === "out" ? "Yes, leave them out" : "Yes, put them back"}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAsking(null)}>
            Cancel
          </button>
        </div>
      </div>
    ) : (
      <button type="button" className={which === "out" ? "btn" : "btn btn-secondary"} style={{ justifySelf: "start" }} onClick={() => setAsking(which)}>
        {which === "out" ? `Leave out ${count(rows.length)}` : `Put back ${count(rows.length)}`}
      </button>
    );

  return (
    <div className="stack">
      <p className="hint" style={{ margin: 0 }}>
        For sales you also have in QuickBooks. Sales with a package, gift certificate or account credit are never touched. Receipts, visits and clients stay as they are, and nobody is refunded.
      </p>
      <form className="row" onSubmit={show} noValidate aria-label="Choose days" style={{ alignItems: "end" }}>
        <Field label="First day" type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: "12rem" }} />
        <Field label="Last day" type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: "12rem" }} />
        <button className="btn btn-secondary" type="submit" disabled={busy}>
          Show sales
        </button>
      </form>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {shown && (
        <>
          <section className="stack" aria-labelledby="lo-can">
            <h2 id="lo-can" style={{ margin: 0 }}>
              Individual sales ({can.length})
            </h2>
            {can.length ? (
              <>
                {ask("out", can)}
                {list(can)}
              </>
            ) : (
              <p className="muted">None from {days}.</p>
            )}
          </section>
          {out.length > 0 && (
            <section className="stack" aria-labelledby="lo-out">
              <h2 id="lo-out" style={{ margin: 0 }}>
                Left out ({out.length})
              </h2>
              {ask("back", out)}
              {list(out)}
            </section>
          )}
          {kept.length > 0 && (
            <section className="stack" aria-labelledby="lo-kept">
              <h2 id="lo-kept" style={{ margin: 0 }}>
                Staying in your books ({kept.length})
              </h2>
              {list(kept)}
            </section>
          )}
        </>
      )}
    </div>
  );
}
