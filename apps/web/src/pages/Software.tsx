import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { NEXUS_LEVEL_LABEL, SOFTWARE_STATUS_LABEL, formatCents, monthLabel, tenthsPercent, toCsv } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { onlineGifts } from "../lib/online-gifts";
import { software, type SoftwareCustomer, type SoftwareOverview, type SoftwareReport, type SoftwareStates } from "../lib/software";

/**
 * Software company module (owner, 2026-12-12): subscriber numbers, customer accounts and sales by state from the
 * company's own Stripe account, with the books kept automatically. Owner and bookkeeper. Look only: changes are
 * made in Stripe and read back here.
 */

function download(file: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const money = (c: number) => (c / 100).toFixed(2);
const errText = (e: unknown, what: string) => (e instanceof ApiError ? e.message : `Could not load ${what}.`);
const per = (interval: string, count: number) => (count > 1 ? `every ${count} ${interval}s` : interval === "year" ? "a year" : interval === "week" ? "a week" : interval === "day" ? "a day" : "a month");

function statusText(c: SoftwareCustomer): string {
  const s = c.subscription;
  if (!s) return "No subscription";
  const base = SOFTWARE_STATUS_LABEL[s.status] ?? s.status;
  if (s.status === "trialing" && s.trialEnd) return `${base} until ${shortDate(s.trialEnd)}`;
  if (s.status === "canceled" && s.endedOn) return `${base} ${shortDate(s.endedOn)}`;
  if (s.cancelAtPeriodEnd && s.periodEnd) return `${base}, ends ${shortDate(s.periodEnd)}`;
  return base;
}

export function Software() {
  const { business } = useCurrentBusiness();
  const allowed = business?.permissions.includes("software:read") ?? false;
  const on = business?.modules.includes("software") ?? false;
  const [o, setO] = useState<SoftwareOverview | null>(null);
  const [customers, setCustomers] = useState<SoftwareCustomer[] | null>(null);
  const [states, setStates] = useState<SoftwareStates | null>(null);
  const [errors, setErrors] = useState<Partial<Record<SoftwareReport, string>>>({});
  const [version, setVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [pk, setPk] = useState("");
  const [sk, setSk] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [search, setSearch] = useState("");
  const [allStates, setAllStates] = useState(false);
  const fail = (id: SoftwareReport, what: string) => (e: unknown) => setErrors((x) => ({ ...x, [id]: errText(e, what) }));

  useEffect(() => {
    if (!business || !allowed || !on) return;
    setErrors({});
    software
      .overview(business.id)
      .then((r) => {
        setO(r);
        if (r.connected && r.historyDone) {
          software.customers(business.id).then((x) => setCustomers(x.customers)).catch(fail("customers", "customers"));
          software.states(business.id).then(setStates).catch(fail("states", "sales by state"));
        }
      })
      .catch(fail("overview", "your numbers"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business, allowed, on, version]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (customers ?? []).filter((c) => !q || c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q));
  }, [customers, search]);

  if (!business) return null;
  if (!allowed) return <Alert kind="error">Software subscriptions are for the owner and the bookkeeper.</Alert>;
  if (!on) return <Alert kind="info">Software subscriptions are turned off. The owner can turn them on under More, Modules.</Alert>;

  async function syncNow() {
    setSyncing(true);
    setNote(null);
    try {
      const r = await software.sync(business!.id);
      setNote({ kind: "success", text: `Read from Stripe: ${r.customers} customers, ${r.subscriptions} subscriptions, ${r.invoices} invoices.` });
      setVersion((v) => v + 1);
    } catch (e) {
      setNote({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't read Stripe. Please try again." });
      setVersion((v) => v + 1);
    } finally {
      setSyncing(false);
    }
  }

  async function connect(e: FormEvent) {
    e.preventDefault();
    setConnecting(true);
    setNote(null);
    try {
      await onlineGifts.connect(business!.id, { publishableKey: pk.trim(), secretKey: sk.trim() });
      setPk("");
      setSk("");
      await syncNow();
    } catch (err) {
      setNote({ kind: "error", text: err instanceof ApiError ? err.message : "Couldn't connect Stripe." });
    } finally {
      setConnecting(false);
    }
  }

  function exportCsv(report: SoftwareReport, file: string, header: string[], rows: Array<Array<string | number | null>>) {
    download(file, toCsv(header, rows));
    software.exported(business!.id, report, rows.length).catch(() => {});
  }

  const statesShown = states ? states.states.filter((s) => allStates || s.last12Cents > 0 || s.level === "home" || s.level === "near" || s.level === "over") : [];
  const warn = states?.states.filter((s) => s.level === "near" || s.level === "over") ?? [];

  return (
    <div className="stack">
      <PageTitle sub="Subscribers, recurring income and sales by state from your Stripe account. Payments, refunds and Stripe's fees go into your books by themselves.">Software subscriptions</PageTitle>
      {note && <Alert kind={note.kind}>{note.text}</Alert>}
      {errors.overview && <Alert kind="error">{errors.overview}</Alert>}

      {o && (
        <section className="card stack" aria-labelledby="sw-stripe">
          <h2 id="sw-stripe">Stripe</h2>
          {o.connected ? (
            <>
              <p>
                Connected{o.testMode ? " in test mode (no real money moves)" : ""}.{" "}
                {o.syncedAt ? `Last read ${new Date(o.syncedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. It's read again every 6 hours.` : "Not read yet."}
              </p>
              {o.syncError && <Alert kind="error">{o.syncError}</Alert>}
              <p className="hint">Look only: refunds, cancellations and plan changes are made in Stripe and show here after the next read.</p>
              <div className="row">
                <button type="button" className="btn btn-secondary" onClick={syncNow} disabled={syncing}>
                  {syncing ? "Reading Stripe…" : "Read Stripe now"}
                </button>
              </div>
            </>
          ) : o.canConnect ? (
            <form className="stack" onSubmit={connect} noValidate>
              <p>Connect the Stripe account your subscriptions are billed through. The first time, all of its history is read in.</p>
              <ol className="stack" style={{ paddingLeft: "1.25rem", margin: 0 }}>
                <li>In Stripe, open Developers, then API keys.</li>
                <li>Copy the Publishable key and the Secret key below. A restricted key works too, with Read access to customers, subscriptions, invoices, products and balance.</li>
              </ol>
              <Field label="Publishable key" autoComplete="off" spellCheck={false} placeholder="pk_live_…" value={pk} onChange={(e) => setPk(e.target.value)} />
              <Field
                label="Secret key"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                hint="Stored encrypted. It is never shown again. Don't send it to anyone."
                placeholder="sk_live_…"
                value={sk}
                onChange={(e) => setSk(e.target.value)}
              />
              <div>
                <button className="btn" type="submit" disabled={connecting || !pk.trim() || !sk.trim()}>
                  {connecting ? "Connecting and reading Stripe…" : "Connect Stripe"}
                </button>
              </div>
            </form>
          ) : (
            <p>Stripe isn't connected yet. Ask the owner to connect it here.</p>
          )}
        </section>
      )}

      {o?.connected && o.historyDone && (
        <>
          <Section id="overview" title="Your numbers">
            <ul className="stat-row plain-list" aria-label="Now">
              <Stat value={formatCents(o.now.mrrCents)} label="Recurring income a month" />
              <Stat value={formatCents(o.now.arrCents)} label="A year at this rate" />
              <Stat value={String(o.now.subscribers)} label="Paying subscribers" />
              <Stat value={String(o.now.trialing)} label="On a free trial" />
              {o.now.pastDue > 0 && <Stat value={String(o.now.pastDue)} label="Card failed" />}
            </ul>
            <h3>This month in your books</h3>
            <ul className="stat-row plain-list" aria-label="This month in your books">
              <Stat value={formatCents(o.thisMonth.incomeCents)} label="Subscription income" />
              <Stat value={formatCents(o.thisMonth.refundsCents)} label="Refunds" />
              <Stat value={formatCents(o.thisMonth.feesCents)} label="Stripe fees" />
              {o.basis === "accrual" && <Stat value={formatCents(o.thisMonth.paidAheadCents)} label="Paid ahead (owed until earned)" />}
            </ul>
            <p className="hint">
              {o.basis === "accrual"
                ? "Accrual: a monthly payment counts the day it's paid; a yearly one is spread over its 12 months. "
                : "Cash: each payment counts the day it's paid. "}
              Income is before the sales tax Stripe collected. It's all in Accounting's Profit and loss.
            </p>
            <Table caption="By month (last 12 months)" head={["Month", "Recurring a month", "Paying", "Trials started", "New paying", "Cancelled", "Churn"]}>
              {[...o.months].reverse().map((m) => (
                <tr key={m.month}>
                  <th scope="row">
                    <abbr title={monthLabel(m.month)}>{monthLabel(m.month).slice(0, 3)}</abbr> {m.month.slice(0, 4)}
                  </th>
                  <td className="num">{formatCents(m.mrrCents)}</td>
                  <td className="num">{m.subscribers}</td>
                  <td className="num">{m.trialsStarted}</td>
                  <td className="num">{m.newPaying}</td>
                  <td className="num">{m.cancelled}</td>
                  <td className="num">{tenthsPercent(m.churnTenths)}</td>
                </tr>
              ))}
            </Table>
            <p className="hint">Recurring income uses each subscription's current price. Churn is cancellations out of the paying subscribers at the start of the month.</p>
            <DownloadButton
              label="numbers by month"
              onClick={() =>
                exportCsv(
                  "overview",
                  `subscriptions-by-month-${o.today}.csv`,
                  ["Month", "Recurring income a month", "Paying subscribers", "On a free trial", "Trials started", "New paying", "Cancelled", "Churn %"],
                  o.months.map((m) => [monthLabel(m.month), money(m.mrrCents), m.subscribers, m.trialing, m.trialsStarted, m.newPaying, m.cancelled, (m.churnTenths / 10).toFixed(1)]),
                )
              }
            />
          </Section>

          <Section id="customers" title="Customer accounts" error={errors.customers} loading={!customers}>
            {customers &&
              (customers.length === 0 ? (
                <p className="muted">No subscribers in Stripe yet.</p>
              ) : (
                <>
                  <Field label="Find a customer" type="search" hint="Name or email" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
                  <p className="hint" role="status">
                    {shown.length === customers.length ? `${customers.length} customers` : `${shown.length} of ${customers.length} customers`}
                  </p>
                  <ul className="visit-list" aria-label="Customers">
                    {shown.map((c) => (
                      <li key={c.id} className="card stack software-customer">
                        <div>
                          <strong>{c.name || c.email || "No name in Stripe"}</strong>
                          {c.name && c.email && <div className="hint">{c.email}</div>}
                        </div>
                        <dl className="software-facts">
                          <div>
                            <dt>Plan</dt>
                            <dd>{c.subscription ? `${c.subscription.plan}, ${formatCents(c.subscription.amountCents)} ${per(c.subscription.interval, c.subscription.intervalCount)}` : "None"}</dd>
                          </div>
                          <div>
                            <dt>Status</dt>
                            <dd>
                              {statusText(c)}
                              {c.failedPayments > 0 && <> · {c.failedPayments === 1 ? "1 failed payment" : `${c.failedPayments} failed payments`}</>}
                            </dd>
                          </div>
                          <div>
                            <dt>Paid in total</dt>
                            <dd>
                              {formatCents(c.paidCents)}
                              {c.lastPaid && <span className="hint"> (last {shortDate(c.lastPaid)})</span>}
                            </dd>
                          </div>
                          <div>
                            <dt>Customer since</dt>
                            <dd>
                              {shortDate(c.since)}
                              {c.state && ` · ${c.state}`}
                            </dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                  <DownloadButton
                    label="customer accounts"
                    onClick={() =>
                      exportCsv(
                        "customers",
                        `customers-${o.today}.csv`,
                        ["Customer", "Email", "State", "Plan", "Price", "Every", "Status", "Recurring a month", "Paid in total", "Payments", "Last paid", "Failed payments", "Customer since"],
                        customers.map((c) => [
                          c.name, c.email, c.state ?? "", c.subscription?.plan ?? "", c.subscription ? money(c.subscription.amountCents) : "", c.subscription ? per(c.subscription.interval, c.subscription.intervalCount) : "",
                          statusText(c), c.subscription && ["active", "past_due"].includes(c.subscription.status) ? money(c.subscription.monthlyCents) : "0.00",
                          money(c.paidCents), c.payments, c.lastPaid ?? "", c.failedPayments, c.since,
                        ]),
                      )
                    }
                  />
                </>
              ))}
          </Section>

          <Section id="states" title="Sales by state" error={errors.states} loading={!states}>
            {states && (
              <>
                <p className="hint">
                  Subscription sales (before tax) to customers in each state, from their billing address. A state makes sellers from elsewhere collect its sales tax once sales there pass its
                  threshold; you're warned at 80%. Whether a state taxes software subscriptions at all differs: ask your accountant before collecting.
                </p>
                {!states.homeState && <Alert kind="info">Set your business's state (More, Branding) so your own state is marked.</Alert>}
                {warn.length > 0 && (
                  <Alert kind="info">
                    {warn.map((s) => `${s.name}: ${NEXUS_LEVEL_LABEL[s.level].toLowerCase()} (${s.percent}%)`).join(". ")}. Talk to your accountant about registering there.
                  </Alert>
                )}
                {states.unknownState > 0 && <p className="hint">{states.unknownState === 1 ? "1 payment has" : `${states.unknownState} payments have`} no state in Stripe, so it isn't counted here.</p>}
                <Table caption={`Sales by state (${states.year} and the last 12 months)`} head={["State", `${states.year}`, "Last 12 months", "Threshold", "Where you stand"]}>
                  {statesShown.map((s) => (
                    <tr key={s.code}>
                      <th scope="row">{s.name}</th>
                      <td className="num">
                        {formatCents(s.yearCents)} <span className="hint">({s.yearSales})</span>
                      </td>
                      <td className="num">
                        {formatCents(s.last12Cents)} <span className="hint">({s.last12Sales})</span>
                      </td>
                      <td className="num">{s.threshold}</td>
                      <td className="num">
                        {NEXUS_LEVEL_LABEL[s.level]}
                        {(s.level === "under" || s.level === "near" || s.level === "over") && ` (${s.percent}%)`}
                      </td>
                    </tr>
                  ))}
                </Table>
                <p className="hint">The number in brackets is how many sales. States check different periods (last year, this year or the last 12 months), so both are shown.</p>
                <label className="choice">
                  <input type="checkbox" checked={allStates} onChange={(e) => setAllStates(e.target.checked)} />
                  <span>Show every state</span>
                </label>
                <DownloadButton
                  label="sales by state"
                  onClick={() =>
                    exportCsv(
                      "states",
                      `sales-by-state-${o.today}.csv`,
                      ["State", `${states.year} sales`, `${states.year} number of sales`, "Last 12 months sales", "Last 12 months number of sales", "Threshold", "Where you stand", "Percent of threshold"],
                      states.states.map((s) => [s.name, money(s.yearCents), s.yearSales, money(s.last12Cents), s.last12Sales, s.threshold, NEXUS_LEVEL_LABEL[s.level], s.percent]),
                    )
                  }
                />
              </>
            )}
          </Section>
        </>
      )}
      {o?.connected && !o.historyDone && !o.syncError && <p role="status">Reading Stripe's history for the first time. Choose Read Stripe now if it hasn't started.</p>}
    </div>
  );
}

function Section({ id, title, error, loading, children }: { id: string; title: string; error?: string; loading?: boolean; children: ReactNode }) {
  return (
    <section className="card stack" aria-labelledby={`sw-${id}`}>
      <h2 id={`sw-${id}`}>{title}</h2>
      {error ? <Alert kind="error">{error}</Alert> : loading ? <p role="status">Loading…</p> : children}
    </section>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <li className="card stat">
      <span className="stat-value">{value}</span>
      <span className="hint">{label}</span>
    </li>
  );
}

function Table({ caption, head, children }: { caption: string; head: string[]; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={`${caption} table`} tabIndex={0}>
      <table className="report-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={i === 0 ? undefined : "num"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function DownloadButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="row">
      <button type="button" className="btn btn-secondary" onClick={onClick}>
        Download spreadsheet<span className="visually-hidden"> of {label}</span>
      </button>
    </div>
  );
}
