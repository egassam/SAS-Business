import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { INVOICE_STATUS_LABELS, INVOICE_TERMS, formatCents, formatInvoiceNumber } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { invoices, type InvoiceList, type InvoiceRow, type InvoiceSettings } from "../lib/invoices";

const SHOW = [
  { id: "open", label: "Unpaid" },
  { id: "draft", label: "Drafts" },
  { id: "paid", label: "Paid and void" },
  { id: "all", label: "All" },
] as const;

export function invoiceTitle(i: { number: number | null }): string {
  return i.number ? formatInvoiceNumber(i.number) : "Draft invoice";
}

export function StatusBadge({ status, daysOverdue }: { status: InvoiceRow["status"]; daysOverdue?: number }) {
  const warn = status === "overdue";
  return (
    <span className={`badge${warn ? " badge-warn" : ""}`}>
      {INVOICE_STATUS_LABELS[status]}
      {warn && daysOverdue ? ` ${daysOverdue} day${daysOverdue === 1 ? "" : "s"}` : ""}
    </span>
  );
}

/** Invoices: who owes you, drafts to send, and the invoice settings. */
export function Invoices() {
  const { business } = useCurrentBusiness();
  const [params] = useSearchParams();
  const clientFilter = params.get("client") ?? undefined;
  const [show, setShow] = useState<string>(params.get("show") ?? (clientFilter ? "all" : "open"));
  const [list, setList] = useState<InvoiceList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  const allowed = Boolean(business?.permissions.includes("finance:read") && business.permissions.includes("phi:read"));

  const load = useCallback(() => {
    if (!businessId || !allowed) return;
    invoices
      .list(businessId, show, clientFilter)
      .then(setList)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load invoices."));
  }, [businessId, allowed, show, clientFilter]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!allowed) {
    return (
      <div className="stack">
        <PageTitle>Invoices</PageTitle>
        <Alert kind="info">Only the owner and managers who can see clients and the books can see invoices.</Alert>
      </div>
    );
  }
  const canWrite = business.permissions.includes("finance:write");
  const clientName = clientFilter ? list?.invoices[0]?.clientName : undefined;

  return (
    <div className="stack">
      <p>
        <Link to="/accounting">
          <span aria-hidden="true">‹ </span>Accounting
        </Link>
      </p>
      <PageTitle sub={clientFilter ? `Invoices for ${clientName ?? "this client"}.` : "Bill a client or an organization, and keep track of what they still owe."}>Invoices</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}

      {canWrite && (
        <div className="row">
          <Link className="btn" to={clientFilter ? `/invoices/new?client=${clientFilter}` : "/invoices/new"}>
            New invoice
          </Link>
          {clientFilter && (
            <Link className="btn btn-secondary" to="/invoices">
              All invoices
            </Link>
          )}
        </div>
      )}

      {list && (
        <dl className="summary-cards">
          <div className="summary-card">
            <dt>Still owed to you</dt>
            <dd>{formatCents(list.summary.openCents)}</dd>
          </div>
          <div className={`summary-card${list.summary.overdueCount ? " is-bad" : ""}`}>
            <dt>Overdue</dt>
            <dd>
              {formatCents(list.summary.overdueCents)}
              <span className="hint"> ({list.summary.overdueCount})</span>
            </dd>
          </div>
          <div className="summary-card">
            <dt>Drafts not sent</dt>
            <dd>{list.summary.draftCount}</dd>
          </div>
        </dl>
      )}

      <section className="stack" aria-labelledby="invoice-list-title">
        <h2 id="invoice-list-title">{SHOW.find((s) => s.id === show)?.label ?? "Invoices"}</h2>
        <div className="chip-row" role="group" aria-label="Show">
          {SHOW.map((s) => (
            <button key={s.id} className="chip" aria-pressed={s.id === show} onClick={() => setShow(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
        {!list && !error && <p role="status">Loading…</p>}
        {list && list.invoices.length === 0 && (
          <p className="muted">{show === "open" ? "Nobody owes you anything right now." : "No invoices here yet."}</p>
        )}
        {list && list.invoices.length > 0 && (
          <ul className="visit-list">
            {list.invoices.map((i) => (
              <li key={i.id}>
                <Link className="card more-link" to={`/invoices/${i.id}`}>
                  <span className="row" style={{ justifyContent: "space-between" }}>
                    <strong>
                      {invoiceTitle(i)} · {i.clientName}
                    </strong>
                    <StatusBadge status={i.status} daysOverdue={i.daysOverdue} />
                  </span>
                  <span className="hint">
                    {i.opening ? "Carried over from QuickBooks · " : ""}
                    {shortDate(i.invoiceDate)} · {formatCents(i.totalCents)}
                    {i.status === "partly_paid" || (i.status === "overdue" && i.paidCents > 0) ? ` · ${formatCents(i.balanceCents)} left` : ""}
                    {["unpaid", "partly_paid", "overdue"].includes(i.status) ? ` · Due ${shortDate(i.dueDate)}` : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canWrite && !clientFilter && <SettingsForm businessId={business.id} />}
    </div>
  );
}

function SettingsForm({ businessId }: { businessId: string }) {
  const [s, setS] = useState<InvoiceSettings | null>(null);
  const [next, setNext] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    invoices
      .settings(businessId)
      .then((v) => {
        setS(v);
        setNext(String(v.nextNumber));
      })
      .catch(() => setS(null));
  }, [businessId]);
  if (!s) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const n = Number(next);
    if (!Number.isInteger(n) || n < 1) return setMessage({ kind: "error", text: "Enter a whole number for the next invoice number." });
    try {
      await invoices.saveSettings(businessId, { nextNumber: n, termsDays: s!.termsDays, from: s!.from, howToPay: s!.howToPay, footer: s!.footer });
      setMessage({ kind: "success", text: `Saved. The next invoice will be ${formatInvoiceNumber(n)}.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <details className="card">
      <summary>
        <h2 style={{ display: "inline" }}>Invoice settings</h2>
      </summary>
      <form className="stack" onSubmit={save} noValidate style={{ marginTop: "1rem" }}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        <Field
          label="Next invoice number"
          hint={`Moving from QuickBooks or another app? Continue your numbering: enter one more than your last invoice. It must be ${s.lowestNextNumber} or more.`}
          inputMode="numeric"
          value={next}
          onChange={(e) => setNext(e.target.value.replace(/\D/g, ""))}
        />
        <div className="field">
          <label htmlFor="inv-default-terms">Usual payment terms</label>
          <select id="inv-default-terms" value={s.termsDays} onChange={(e) => setS({ ...s, termsDays: Number(e.target.value) })}>
            {INVOICE_TERMS.map((t) => (
              <option key={t.days} value={t.days}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <TextArea label="Your business details on invoices (optional)" hint="Mailing address, phone, website or tax ID." rows={3} value={s.from} onChange={(e) => setS({ ...s, from: e.target.value })} />
        <TextArea
          label="How to pay (optional)"
          hint="For example: Make checks payable to… Mail to… Zelle, Venmo or Cash App. Printed on every invoice."
          rows={3}
          value={s.howToPay}
          onChange={(e) => setS({ ...s, howToPay: e.target.value })}
        />
        <Field label="Line at the bottom (optional)" hint="For example: Thank you for your business!" value={s.footer} onChange={(e) => setS({ ...s, footer: e.target.value })} autoComplete="off" />
        <div>
          <button className="btn" type="submit">
            Save invoice settings
          </button>
        </div>
      </form>
    </details>
  );
}
