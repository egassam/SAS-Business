import { useCallback, useEffect, useState, type FormEvent } from "react";
import { surcharge, type SurchargeSettings } from "../lib/surcharge";
import { Link, useSearchParams } from "react-router";
import { INVOICE_REMINDER_DAY_CHOICES, INVOICE_REPEAT_LABELS, INVOICE_STATUS_LABELS, INVOICE_TERMS, MAX_INVOICE_REMINDER_STEPS, formatCents, formatInvoiceNumber } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { invoices, type InvoiceList, type InvoiceRow, type InvoiceSettings, type RepeatRow } from "../lib/invoices";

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
    // A slower answer for the filter picked before must not replace this one.
    let current = true;
    invoices
      .list(businessId, show, clientFilter)
      .then((r) => current && setList(r))
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load invoices."));
    return () => {
      current = false;
    };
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
          {!clientFilter && (
            <Link className="btn btn-secondary" to="/invoices/unpaid">
              Unpaid by age
            </Link>
          )}
        </div>
      )}
      {!canWrite && !clientFilter && (
        <p>
          <Link to="/invoices/unpaid">Unpaid by age</Link>
        </p>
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
                    {i.opening ? "Carried over from your old program · " : ""}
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

      {!clientFilter && <Repeats businessId={business.id} />}
      {canWrite && !clientFilter && <SettingsForm businessId={business.id} />}
    </div>
  );
}

/** Invoices that repeat, with when the next one is made. Shown once there is one. */
function Repeats({ businessId }: { businessId: string }) {
  const [rows, setRows] = useState<RepeatRow[] | null>(null);
  useEffect(() => {
    invoices
      .repeats(businessId)
      .then((r) => setRows(r.repeats))
      .catch(() => setRows(null));
  }, [businessId]);
  if (!rows?.length) return null;
  return (
    <section className="stack" aria-labelledby="repeat-title">
      <h2 id="repeat-title">Repeating invoices</h2>
      <ul className="visit-list">
        {rows.map((r) => (
          <li key={r.invoiceId}>
            <Link className="card more-link" to={`/invoices/${r.invoiceId}`}>
              <strong>
                {r.clientName} · {formatCents(r.totalCents)}
              </strong>
              <span className="hint">
                {r.active ? `${INVOICE_REPEAT_LABELS[r.every]} · Next ${shortDate(r.nextDate)} · ${r.mode === "email" ? "Emailed" : "Made as a draft"}` : "Stopped"}
              </span>
              {r.lastError && <span className="hint error-text">{r.lastError}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the card link adds, from the credit card surcharge settings (which cover invoices too). */
function invoiceFeeText(fee: SurchargeSettings | null): string {
  if (!fee || !fee.bps || !fee.startsOn) return "No card fee is added to invoices. To add one, see More, then Credit card surcharge.";
  const rate = `${fee.bps / 100}%`;
  const start = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${fee.startsOn}T00:00:00Z`));
  return `${fee.chargingNow ? `Your ${rate}` : `Starting ${start}, your ${rate}`} credit card surcharge is added to card payments on invoices. There is none on debit cards. The client sees the total before paying. To change it, see More, then Credit card surcharge.`;
}

function SettingsForm({ businessId }: { businessId: string }) {
  const [s, setS] = useState<InvoiceSettings | null>(null);
  const [fee, setFee] = useState<SurchargeSettings | null>(null);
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
    surcharge.load(businessId).then(setFee).catch(() => setFee(null));
  }, [businessId]);
  if (!s) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const n = Number(next);
    if (!Number.isInteger(n) || n < 1) return setMessage({ kind: "error", text: "Enter a whole number for the next invoice number." });
    try {
      await invoices.saveSettings(businessId, { nextNumber: n, termsDays: s!.termsDays, from: s!.from, howToPay: s!.howToPay, footer: s!.footer, reminderDays: s!.reminderDays, cardPayments: s!.cardPayments });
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
        <fieldset className="stack">
          <legend className="legend">Pay by card</legend>
          <label className="choice">
            <input type="checkbox" checked={s.cardPayments} disabled={!s.stripeConnected} aria-describedby="inv-card-hint" onChange={() => setS({ ...s, cardPayments: !s.cardPayments })} />
            <span>Add a "Pay by card" link to invoice emails and reminders</span>
          </label>
          <p className="hint" id="inv-card-hint" style={{ margin: 0 }}>
            {s.stripeConnected
              ? `Clients pay what they owe on a secure page through your Stripe account, and the payment is recorded on the invoice. ${invoiceFeeText(fee)}`
              : "Connect Stripe first (More, then Sell gift certificates online)."}
          </p>
        </fieldset>
        <Field label="Line at the bottom (optional)" hint="For example: Thank you for your business!" value={s.footer} onChange={(e) => setS({ ...s, footer: e.target.value })} autoComplete="off" />
        <fieldset className="stack">
          <legend className="legend">Overdue reminders</legend>
          <p className="hint" id="inv-reminder-hint">
            {s.emailReady
              ? `Email the client a reminder, with the invoice attached, this many days after the due date. Only for invoices you emailed from the app. Choose up to ${MAX_INVOICE_REMINDER_STEPS}, or none to turn reminders off.`
              : "Set up email first (More, then Email and reminders) to send reminders."}
          </p>
          <div className="chip-row">
            {INVOICE_REMINDER_DAY_CHOICES.map((d) => {
              const on = s.reminderDays.includes(d);
              return (
                <label key={d} className="chip choice-chip">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!s.emailReady || (!on && s.reminderDays.length >= MAX_INVOICE_REMINDER_STEPS)}
                    aria-describedby="inv-reminder-hint"
                    onChange={() => setS({ ...s, reminderDays: on ? s.reminderDays.filter((x) => x !== d) : [...s.reminderDays, d].sort((a, b) => a - b) })}
                  />
                  {d} {d === 1 ? "day" : "days"} late
                </label>
              );
            })}
          </div>
        </fieldset>
        <div>
          <button className="btn" type="submit">
            Save invoice settings
          </button>
        </div>
      </form>
    </details>
  );
}
