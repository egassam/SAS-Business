import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { EXPENSE_METHOD_LABELS, PAYMENT_METHOD_LABELS, expenseCategoryLabel, formatCents, type PaymentMethod } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { ApiError } from "../lib/api";
import { books, type LeftOutExpense, type LeftOutSale } from "../lib/books";
import { addDays, shortDate } from "../lib/dates";

type Kind = "sale" | "expense";
type Shown = { from: string; to: string; sales: LeftOutSale[]; expenses: LeftOutExpense[] };
interface Item {
  id: string;
  leftOut: boolean;
  keep: string | null;
  cents: number;
}

const KEEP: Record<NonNullable<LeftOutSale["keep"]>, string> = {
  package: "Sold or used a package",
  gift: "Sold or used a gift certificate",
  credit: "Used or earned account credit",
  deposit: "Has a booking deposit",
  later: "Card to charge later",
  reconciled: "On a reconciled bank statement",
};
const count = (kind: Kind, n: number) => `${n} ${kind}${n === 1 ? "" : "s"}`;
const total = (rows: Item[]) => formatCents(rows.reduce((t, r) => t + r.cents, 0));
const errText = (e: unknown, other: string) => (e instanceof ApiError ? e.message : other);

/** Sales and expenses already in the business's other books (QuickBooks): left out here so nothing counts twice, and put back if needed. */
export function LeftOutView({ businessId, today, booksStart }: { businessId: string; today: string; booksStart: string | null }) {
  // The month before the books start here, once they have; this month until then.
  const last = booksStart && booksStart <= today ? addDays(booksStart, -1) : today;
  const [from, setFrom] = useState(`${last.slice(0, 7)}-01`);
  const [to, setTo] = useState(last);
  const [shown, setShown] = useState<Shown | null>(null);
  const [asking, setAsking] = useState<`${Kind}-${"out" | "back"}` | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const fetchDays = async (f: string, t: string): Promise<Shown> => ({ from: f, to: t, ...(await books.leftOutSales(businessId, f, t)) });

  async function show(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setAsking(null);
    if (!from || !to) return setMessage({ kind: "error", text: "Choose both days." });
    setBusy(true);
    try {
      setShown(await fetchDays(from, to));
    } catch (err) {
      setShown(null);
      setMessage({ kind: "error", text: errText(err, "Could not load them.") });
    } finally {
      setBusy(false);
    }
  }

  async function change(kind: Kind, rows: Item[], leaveOut: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      await books.leaveOut(businessId, kind, leaveOut, rows.map((r) => r.id));
      const n = count(kind, rows.length);
      setMessage({
        kind: "success",
        text: leaveOut ? `${n} left out of your books and reports here. ${kind === "sale" ? "The receipts are still on your clients' records." : "You can still see them under Expenses."}` : `${n} put back in your books and reports.`,
      });
      setAsking(null);
      setShown(await fetchDays(shown!.from, shown!.to));
    } catch (err) {
      setMessage({ kind: "error", text: errText(err, "Nothing was changed. Try again.") });
    } finally {
      setBusy(false);
    }
  }

  const days = shown ? `${shortDate(shown.from)} to ${shortDate(shown.to)}` : "";
  const ask = (kind: Kind, leaveOut: boolean, rows: Item[]) => {
    const key = `${kind}-${leaveOut ? "out" : "back"}` as const;
    const n = count(kind, rows.length);
    if (asking !== key)
      return (
        <button type="button" className={leaveOut ? "btn" : "btn btn-secondary"} style={{ justifySelf: "start" }} onClick={() => setAsking(key)}>
          {leaveOut ? `Leave out ${n}` : `Put back ${n}`}
        </button>
      );
    return (
      <div className="card stack" role="group" aria-label={leaveOut ? `Leave these ${kind}s out?` : `Put these ${kind}s back?`}>
        <p style={{ margin: 0 }}>
          {leaveOut
            ? `Leave out ${n}, ${total(rows)}, from ${days}? They stop counting in your books and reports here${kind === "sale" ? ", tips and sales tax included" : ""}. You can put them back.`
            : `Put back ${n}, ${total(rows)}, from ${days}? They count in your books and reports here again.`}
        </p>
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => void change(kind, rows, leaveOut)}>
            {busy ? "Saving…" : leaveOut ? "Yes, leave them out" : "Yes, put them back"}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAsking(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  };

  /** One kind: what can be left out, what is, and what stays with why. */
  const part = <T extends Item>(kind: Kind, titles: [string, string, string], rows: T[], item: (r: T) => ReactNode) => {
    const list = (some: T[]) => (
      <ul className="visit-list">
        {some.map((r) => (
          <li key={r.id}>{item(r)}</li>
        ))}
      </ul>
    );
    const groups: Array<[string, T[]]> = [
      [titles[0], rows.filter((r) => !r.leftOut && !r.keep)],
      [titles[1], rows.filter((r) => r.leftOut)],
      [titles[2], rows.filter((r) => !r.leftOut && r.keep)],
    ];
    return groups.map(([title, some], i) =>
      i > 0 && !some.length ? null : (
        <section key={title} className="stack" aria-labelledby={`lo-${kind}-${i}`}>
          <h2 id={`lo-${kind}-${i}`} style={{ margin: 0 }}>
            {title} ({some.length})
          </h2>
          {!some.length && <p className="muted">None from {days}.</p>}
          {some.length > 0 && i < 2 && ask(kind, i === 0, some)}
          {some.length > 0 && list(some)}
        </section>
      ),
    );
  };

  const year = last.slice(0, 4);
  return (
    <div className="stack">
      <p className="hint" style={{ margin: 0 }}>
        For sales and expenses you also have in QuickBooks. Sales with a package, gift certificate or account credit are never touched. Receipts, visits and clients stay as they are, and nobody is refunded.
      </p>
      <form className="row" onSubmit={show} noValidate aria-label="Choose days" style={{ alignItems: "end" }}>
        <Field label="First day" type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: "12rem" }} />
        <Field label="Last day" type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: "12rem" }} />
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setFrom(`${year}-01-01`);
            setTo(last);
          }}
        >
          Use all of {year}
        </button>
        <button className="btn" type="submit" disabled={busy}>
          Show
        </button>
      </form>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {shown && (
        <>
          {part("sale", ["Individual sales", "Sales left out", "Sales staying in your books"], shown.sales.map((s) => ({ ...s, cents: s.totalCents - s.refundedCents })), (s) => (
            <Link className="card more-link" to={`/sales/${s.id}`}>
              <strong>
                #{s.receiptNumber} · {formatCents(s.totalCents)}
                {s.refundedCents > 0 && ` (refunded ${formatCents(s.refundedCents)})`}
              </strong>
              <span className="hint">
                {[shortDate(s.date), s.methods.map((m) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m).join(" + "), !s.leftOut && s.keep ? KEEP[s.keep] : null].filter(Boolean).join(" · ")}
              </span>
            </Link>
          ))}
          {part("expense", ["Expenses", "Expenses left out", "Expenses staying in your books"], shown.expenses.map((x) => ({ ...x, cents: x.amountCents })), (x) => (
            <div className="card">
              <strong>
                {formatCents(x.amountCents)} · {expenseCategoryLabel(x.category)}
              </strong>
              <br />
              <span className="hint">{[shortDate(x.date), EXPENSE_METHOD_LABELS[x.method], x.vendor, !x.leftOut && x.keep ? KEEP[x.keep] : null].filter(Boolean).join(" · ")}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
