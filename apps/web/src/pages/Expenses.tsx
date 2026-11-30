import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_METHODS,
  EXPENSE_METHOD_LABELS,
  expenseCategoryLabel,
  formatCents,
  parseDollars,
  reportPeriods,
  type ExpenseCategory,
  type ExpenseMethod,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { accounting, type Expense } from "../lib/accounting";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";

/** Money out: add, correct and remove expenses. */
export function Expenses() {
  const { business } = useCurrentBusiness();
  const today = todayIn(business?.timezone);
  const periods = reportPeriods(today);
  const [periodId, setPeriodId] = useState("this-month");
  const period = periods.find((p) => p.id === periodId)!;
  const [list, setList] = useState<{ expenses: Expense[]; totalCents: number } | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<ExpenseCategory | "">("");
  const [method, setMethod] = useState<ExpenseMethod>("card");
  const [vendor, setVendor] = useState("");
  const [note, setNote] = useState("");
  const formTitle = useRef<HTMLHeadingElement>(null);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId) return;
    accounting
      .expenses(businessId, period.from, period.to)
      .then(setList)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load expenses." }));
  }, [businessId, period.from, period.to]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const canWrite = business.permissions.includes("finance:write");

  function reset() {
    setEditing(null);
    setDate(today);
    setAmount("");
    setCategory("");
    setVendor("");
    setNote("");
  }

  function startEdit(e: Expense) {
    setMessage(null);
    setEditing(e.id);
    setDate(e.date);
    setAmount((e.amountCents / 100).toFixed(2));
    setCategory(e.category);
    setMethod(e.method);
    setVendor(e.vendor);
    setNote(e.note);
    setTimeout(() => formTitle.current?.focus(), 0);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const cents = parseDollars(amount);
    if (!date || cents === null || cents === 0 || !category) return setMessage({ kind: "error", text: "Enter the date, the amount and a category." });
    const body = { date, amountCents: cents, category, method, vendor, note };
    try {
      if (editing) await api(`/api/businesses/${business!.id}/expenses/${editing}`, { method: "PUT", body });
      else await api(`/api/businesses/${business!.id}/expenses`, { body });
      setMessage({ kind: "success", text: `${editing ? "Saved" : "Added"}: ${formatCents(cents)} for ${expenseCategoryLabel(category)}.` });
      reset();
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function remove(e: Expense) {
    try {
      await api(`/api/businesses/${business!.id}/expenses/${e.id}`, { method: "DELETE" });
      setMessage({ kind: "success", text: `Removed ${formatCents(e.amountCents)} for ${expenseCategoryLabel(e.category)}.` });
      setConfirmDelete(null);
      if (editing === e.id) reset();
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove." });
    }
  }

  return (
    <div className="stack">
      <p>
        <Link to="/accounting">
          <span aria-hidden="true">‹ </span>Accounting
        </Link>
      </p>
      <PageTitle sub="Money you spent on the business. Keep receipts with your records.">Expenses</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {canWrite && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="expense-form-title">
          <h2 id="expense-form-title" ref={formTitle} tabIndex={-1}>
            {editing ? "Change expense" : "Add an expense"}
          </h2>
          <div className="row">
            <Field label="Amount in dollars" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="exp-category">Category</label>
            <select id="exp-category" value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory)}>
              <option value="">Choose…</option>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="exp-method">Paid with</label>
            <select id="exp-method" value={method} onChange={(e) => setMethod(e.target.value as ExpenseMethod)}>
              {EXPENSE_METHODS.map((m) => (
                <option key={m} value={m}>
                  {EXPENSE_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </div>
          <Field label="Paid to (optional)" hint="For example the store or landlord." value={vendor} onChange={(e) => setVendor(e.target.value)} autoComplete="off" />
          <Field label="Note (optional)" hint="What it was for. No client names or health details." value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
          <div className="row">
            <button className="btn" type="submit">
              {editing ? "Save changes" : "Add expense"}
            </button>
            {editing && (
              <button className="btn btn-secondary" type="button" onClick={reset}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      <section className="stack" aria-labelledby="expense-list-title">
        <h2 id="expense-list-title">
          {period.label}: {list ? formatCents(list.totalCents) : "…"}
        </h2>
        <div className="chip-row" role="group" aria-label="Period">
          {periods.map((p) => (
            <button key={p.id} className="chip" aria-pressed={p.id === periodId} onClick={() => setPeriodId(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        {!list && <p role="status">Loading…</p>}
        {list && list.expenses.length === 0 && <p className="muted">No expenses in this period.</p>}
        {list && list.expenses.length > 0 && (
          <ul className="visit-list">
            {list.expenses.map((e) => (
              <li key={e.id} className="card stack" style={{ gap: "0.5rem" }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span>
                    <strong>{formatCents(e.amountCents)}</strong> · {expenseCategoryLabel(e.category)}
                    <br />
                    <span className="hint">
                      {shortDate(e.date)} · {EXPENSE_METHOD_LABELS[e.method]}
                      {e.vendor && ` · ${e.vendor}`}
                      {e.note && ` · ${e.note}`}
                    </span>
                  </span>
                  {canWrite && (
                    <span className="row">
                      <button className="btn btn-secondary" onClick={() => startEdit(e)}>
                        Change<span className="visually-hidden"> {formatCents(e.amountCents)} for {expenseCategoryLabel(e.category)} on {shortDate(e.date)}</span>
                      </button>
                      <button className="btn btn-secondary" onClick={() => setConfirmDelete(confirmDelete === e.id ? null : e.id)} aria-expanded={confirmDelete === e.id}>
                        Remove<span className="visually-hidden"> {formatCents(e.amountCents)} for {expenseCategoryLabel(e.category)} on {shortDate(e.date)}</span>
                      </button>
                    </span>
                  )}
                </div>
                {confirmDelete === e.id && (
                  <div className="row">
                    <span>Remove this expense?</span>
                    <button className="btn btn-danger" onClick={() => remove(e)}>
                      Yes, remove
                    </button>
                    <button className="btn btn-secondary" onClick={() => setConfirmDelete(null)}>
                      Keep it
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to="/accounting/reports/expenses">
          Expenses by category report
        </Link>
      </section>
    </div>
  );
}
