import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { INVOICE_PAYMENT_METHODS, INVOICE_PAYMENT_METHOD_LABELS, formatCents, formatEstimateNumber, formatQuantity, onlineTypeLabel, parseDollars, type InvoicePaymentMethod, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { InvoiceFollowUps } from "../components/InvoiceFollowUps";
import { PaymentPhotos } from "../components/PaymentPhotos";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { dayIn, longDate, shortDate } from "../lib/dates";
import { addPaymentPhoto, invoicePhotosUrl } from "../lib/payment-photos";
import { invoices, type Invoice } from "../lib/invoices";
import { StatusBadge, invoiceTitle } from "./Invoices";

/** "Mon, Dec 7" for the date column. */
const dayDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

type Panel = null | "send" | "pay" | "void" | "delete";

/** One invoice. Opening another invoice (for example a copy) starts the page afresh. */

/** "Card online (Stripe)", or the bank account or Cash App it came from. */
const payLabel = (p: { method: InvoicePaymentMethod; onlineType?: string | null }) =>
  p.method === "card_online" && p.onlineType && p.onlineType !== "card" ? `${onlineTypeLabel(p.onlineType)} online (Stripe)` : INVOICE_PAYMENT_METHOD_LABELS[p.method];
export function InvoiceView() {
  const { invoiceId } = useParams();
  return <InvoicePage key={invoiceId} />;
}

/** The printable invoice, sending it, payments, copy for next time, and void. */
function InvoicePage() {
  const { business } = useCurrentBusiness();
  const { invoiceId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [inv, setInv] = useState<Invoice | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(
    params.get("saved") ? { kind: "success", text: "Saved." } : params.get("copied") ? { kind: "success", text: "Copied as a new draft, dated today. Change what's different this time, then send it." } : null,
  );
  const [panel, setPanel] = useState<Panel>(null);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState("");
  const [payMethod, setPayMethod] = useState<InvoicePaymentMethod>("check");
  const [payRef, setPayRef] = useState("");
  const [payPhoto, setPayPhoto] = useState<File | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [refunding, setRefunding] = useState<string | null>(null);
  const [payLink, setPayLink] = useState<string | null | undefined>(undefined);
  const messageRef = useRef<HTMLDivElement>(null);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId || !invoiceId) return;
    invoices
      .get(businessId, invoiceId)
      .then((v) => {
        setInv(v);
        setTo((t) => t || v.clientEmail);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError && e.status !== 404 ? e.message : "This invoice was not found." }));
  }, [businessId, invoiceId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!inv) {
    return (
      <div className="stack">
        <PageTitle>Invoice</PageTitle>
        {message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>}
        <p>
          <Link to="/invoices">All invoices</Link>
        </p>
      </div>
    );
  }
  const canWrite = business.permissions.includes("finance:write");
  const isOwner = business.permissions.includes("business:manage");
  const title = invoiceTitle(inv);
  const activePayments = inv.payments.filter((p) => !p.removed);

  function show(kind: "success" | "error" | "info", text: string) {
    setMessage({ kind, text });
    setTimeout(() => messageRef.current?.focus(), 0);
  }
  async function run(work: () => Promise<string | void>, fallback: string) {
    setBusy(true);
    try {
      const text = await work();
      setPanel(null);
      if (text) show("success", text);
      load();
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : fallback);
      load();
    } finally {
      setBusy(false);
    }
  }

  const sendEmail = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(to.trim())) return show("error", "Enter the email address to send it to, like billing@example.com.");
    void run(async () => {
      const r = await invoices.send(business.id, inv.id, { how: "email", to: to.trim() });
      return `Invoice INV-${String(r.number).padStart(4, "0")} was emailed to ${to.trim()}.`;
    }, "The invoice was not sent.");
  };
  const markSent = () =>
    run(async () => {
      const r = await invoices.send(business.id, inv.id, { how: "mark" });
      return `Marked as sent: INV-${String(r.number).padStart(4, "0")}. Download the PDF or print it to mail or hand over.`;
    }, "Could not mark it as sent.");

  const openPay = () => {
    setPayAmount((inv.balanceCents / 100).toFixed(2));
    setPayDate(inv.today);
    setPayRef("");
    setPayPhoto(null);
    setPanel(panel === "pay" ? null : "pay");
  };
  const savePayment = (e: FormEvent) => {
    e.preventDefault();
    const cents = parseDollars(payAmount);
    if (!cents) return show("error", "Enter the amount paid.");
    if (!payDate) return show("error", "Enter the date it was paid.");
    void run(async () => {
      const { id: paymentId } = await invoices.pay(business.id, inv.id, { paidDate: payDate, amountCents: cents, method: payMethod, reference: payRef });
      const left = inv.balanceCents - cents;
      const saved = left > 0 ? `Payment of ${formatCents(cents)} recorded. ${formatCents(left)} is still owed.` : `Payment of ${formatCents(cents)} recorded. ${title} is paid in full.`;
      if (!payPhoto) return saved;
      // The payment is saved either way: a picture that doesn't go through never makes someone record it twice.
      try {
        await addPaymentPhoto(invoicePhotosUrl(business.id, inv.id, paymentId), payPhoto);
        return `${saved} The picture was added.`;
      } catch (err) {
        return `${saved} But the picture wasn't added${err instanceof ApiError ? ` (${err.message})` : ""}. Use Add a picture under Payments to try again.`;
      }
    }, "The payment was not saved.");
  };
  const removePayment = (paymentId: string, cents: number) =>
    run(async () => {
      await invoices.removePayment(business.id, inv.id, paymentId);
      setRemoving(null);
      return `Removed the ${formatCents(cents)} payment. It stays in the history, marked removed.`;
    }, "Could not remove the payment.");
  const refundCard = (paymentId: string, cents: number) =>
    run(async () => {
      await invoices.refundCard(business.id, inv.id, paymentId);
      setRefunding(null);
      return `${formatCents(cents)} is going back to the client's card through Stripe (5 to 10 days to reach the card). It stays in the history, marked refunded.`;
    }, "The refund didn't go through. Nothing was changed.");
  const showPayLink = async () => {
    try {
      setPayLink((await invoices.payLink(business.id, inv.id)).url);
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Couldn't make the link.");
    }
  };
  const copyPayLink = async () => {
    if (!payLink) return;
    await navigator.clipboard?.writeText(payLink).catch(() => undefined);
    show("success", "Link copied. Paste it in a text or email to the client.");
  };
  const copy = () =>
    run(async () => {
      const r = await invoices.copy(business.id, inv.id);
      navigate(`/invoices/${r.id}?copied=1`);
    }, "Could not copy the invoice.");
  const voidIt = () => run(async () => (await invoices.void(business.id, inv.id), `${title} is void. It no longer counts as income or as money owed.`), "Could not void the invoice.");
  const deleteIt = () =>
    run(async () => {
      await invoices.remove(business.id, inv.id);
      navigate("/invoices?show=draft");
    }, "Could not delete the draft.");

  const lastEmail = inv.emails[0];

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <div className="no-print stack">
        <p>
          <Link to="/invoices">
            <span aria-hidden="true">‹ </span>Invoices
          </Link>
        </p>
        <PageTitle sub={`${inv.clientName} · ${formatCents(inv.totalCents)}`}>{title}</PageTitle>
        {inv.opening && <p className="hint">This balance was carried over from QuickBooks. It counts in what {inv.clientName} owes, but not as income here, since it was income in QuickBooks. If it&rsquo;s wrong, void it and import the balance again.</p>}
        <p className="row">
          <StatusBadge status={inv.status} daysOverdue={inv.daysOverdue} />
          {inv.state === "sent" && <span>{inv.balanceCents > 0 ? `${formatCents(inv.balanceCents)} still owed` : "Paid in full"}</span>}
          {inv.state === "sent" && (inv.bankPendingCents ?? 0) > 0 && <span className="badge">Bank payment pending: {formatCents(inv.bankPendingCents!)}</span>}
          {lastEmail && <span className="hint">{lastEmail.status === "sent" ? `Emailed ${shortDate(dayIn(lastEmail.at, business?.timezone))}` : lastEmail.status === "failed" ? "The last email did not go out" : ""}</span>}
        </p>
        {inv.estimate && (
          <p style={{ margin: 0 }}>
            Made from estimate <Link to={`/estimates/${inv.estimate.id}`}>{formatEstimateNumber(inv.estimate.number ?? 0)}</Link>.
            {inv.state === "draft" && inv.estimate.depositCents > 0 && ` Their ${formatCents(inv.estimate.depositCents)} deposit comes off when you send it.`}
          </p>
        )}
        <div ref={messageRef} tabIndex={-1}>
          {message && <Alert kind={message.kind}>{message.text}</Alert>}
        </div>

        {canWrite && inv.state !== "void" && (
          <div className="row">
            {inv.state === "draft" || inv.balanceCents > 0 ? (
              <button className="btn" aria-expanded={panel === "send"} onClick={() => setPanel(panel === "send" ? null : "send")}>
                {inv.state === "draft" ? "Send" : "Send again"}
              </button>
            ) : null}
            {inv.state === "sent" && inv.balanceCents > 0 && (
              <button className="btn" aria-expanded={panel === "pay"} onClick={openPay}>
                Record a payment
              </button>
            )}
            <a className="btn btn-secondary" href={`/api/businesses/${business.id}/invoices/${inv.id}/pdf`} download>
              Download PDF
            </a>
            <button className="btn btn-secondary" onClick={() => window.print()}>
              Print
            </button>
            {activePayments.length === 0 && !inv.opening && (
              <Link className="btn btn-secondary" to={`/invoices/${inv.id}/edit`}>
                Change
              </Link>
            )}
            <button className="btn btn-secondary" onClick={copy} disabled={busy}>
              Copy for next time
            </button>
            {inv.state === "draft" ? (
              <button className="btn btn-secondary" aria-expanded={panel === "delete"} onClick={() => setPanel(panel === "delete" ? null : "delete")}>
                Delete draft
              </button>
            ) : (
              activePayments.length === 0 && (
                <button className="btn btn-secondary" aria-expanded={panel === "void"} onClick={() => setPanel(panel === "void" ? null : "void")}>
                  Void
                </button>
              )
            )}
          </div>
        )}
        {canWrite && inv.state === "void" && (
          <div className="row">
            <button className="btn btn-secondary" onClick={() => window.print()}>
              Print
            </button>
            <button className="btn" onClick={copy} disabled={busy}>
              Copy as a new invoice
            </button>
          </div>
        )}

        {panel === "send" && (
          <section className="card stack" aria-labelledby="send-title">
            <h2 id="send-title">Send {title === "Draft invoice" ? "this invoice" : title}</h2>
            {inv.business.emailReady ? (
              <form className="stack" onSubmit={sendEmail} noValidate>
                <Field label="Email it to" type="email" autoComplete="off" hint="Sent from your business email, with the invoice as a PDF attachment and in the message." value={to} onChange={(e) => setTo(e.target.value)} />
                <div>
                  <button className="btn" type="submit" disabled={busy}>
                    {busy ? "Sending…" : "Send by email"}
                  </button>
                </div>
              </form>
            ) : (
              <p>
                To email invoices, set up your email first: <Link to="/email">Email and reminders</Link>.
              </p>
            )}
            {inv.state === "draft" && (
              <div className="stack" style={{ gap: "0.5rem" }}>
                <p className="hint">Mailing it or handing it over? Mark it as sent, then download the PDF or print it.</p>
                <div>
                  <button className="btn btn-secondary" onClick={markSent} disabled={busy}>
                    Mark as sent
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {panel === "pay" && (
          <form className="card stack" onSubmit={savePayment} noValidate aria-labelledby="pay-title">
            <h2 id="pay-title">Record a payment</h2>
            <div className="row">
              <Field label="Amount in dollars" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} hint={`${formatCents(inv.balanceCents)} is owed.`} />
              <Field label="Date paid" type="date" value={payDate} max={inv.today} onChange={(e) => setPayDate(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="pay-method">Paid by</label>
              <select id="pay-method" value={payMethod} onChange={(e) => setPayMethod(e.target.value as InvoicePaymentMethod)}>
                {INVOICE_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {INVOICE_PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
            <Field label={payMethod === "check" ? "Check number (optional)" : "Reference (optional)"} value={payRef} onChange={(e) => setPayRef(e.target.value)} autoComplete="off" maxLength={60} />
            <div className="stack" style={{ gap: "0.4rem" }}>
              <div className="row">
                <label className="btn btn-secondary file-button">
                  {payPhoto ? "Choose a different picture" : "Add a picture (optional)"}
                  <input
                    type="file"
                    accept="image/*"
                    aria-describedby="pay-photo-hint"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) setPayPhoto(file);
                    }}
                  />
                </label>
                {payPhoto && (
                  <button type="button" className="btn btn-secondary" onClick={() => setPayPhoto(null)}>
                    Take the picture off
                  </button>
                )}
              </div>
              <span id="pay-photo-hint" className="hint">
                A check or a payment screen, for example. Only for your records: the client never sees it.
              </span>
              <span role="status">{payPhoto ? "Picture ready. It's saved with the payment." : ""}</span>
            </div>
            <div>
              <button className="btn" type="submit" disabled={busy}>
                Save payment
              </button>
            </div>
          </form>
        )}

        {panel === "void" && (
          <div className="card row">
            <span>Void {title}? It stops counting as income and as money owed. It stays in your list, marked void.</span>
            <button className="btn btn-danger" onClick={voidIt} disabled={busy}>
              Yes, void it
            </button>
            <button className="btn btn-secondary" onClick={() => setPanel(null)}>
              Keep it
            </button>
          </div>
        )}
        {panel === "delete" && (
          <div className="card row">
            <span>Delete this draft? This can't be undone.</span>
            <button className="btn btn-danger" onClick={deleteIt} disabled={busy}>
              Yes, delete it
            </button>
            <button className="btn btn-secondary" onClick={() => setPanel(null)}>
              Keep it
            </button>
          </div>
        )}
        {canWrite && (
          <InvoiceFollowUps
            key={`${inv.repeat?.nextDate ?? ""}${inv.remindersOff}`}
            inv={inv}
            businessId={business.id}
            onDone={(kind, text) => {
              show(kind, text);
              load();
            }}
          />
        )}
      </div>

      <article className="card invoice-doc" aria-label={title}>
        <header className="invoice-head">
          <div>
            {inv.business.logoUrl && <img src={inv.business.logoUrl} alt="" className="business-logo" />}
            <p className="invoice-from">
              <strong>{inv.business.name}</strong>
              {inv.business.from && (
                <>
                  <br />
                  <span className="pre-line">{inv.business.from}</span>
                </>
              )}
            </p>
          </div>
          <div className="invoice-meta">
            <p className="invoice-word">{inv.state === "void" ? "VOID" : "Invoice"}</p>
            <dl className="totals">
              <dt>Number</dt>
              <dd>{inv.number ? title : "Draft"}</dd>
              <dt>Date</dt>
              <dd>{shortDate(inv.invoiceDate)}</dd>
              <dt>Due</dt>
              <dd>{inv.termsDays === 0 ? "On receipt" : shortDate(inv.dueDate)}</dd>
            </dl>
          </div>
        </header>
        <div>
          <h2 className="invoice-label">Bill to</h2>
          <p className="pre-line" style={{ margin: 0 }}>
            <strong>{inv.clientName}</strong>
            {inv.billTo && `\n${inv.billTo}`}
          </p>
        </div>
        {inv.workAddress && (
          <div>
            <h2 className="invoice-label">Where the work is done</h2>
            <p className="pre-line" style={{ margin: 0, overflowWrap: "anywhere" }}>{inv.workAddress}</p>
          </div>
        )}
        <table>
          <caption className="visually-hidden">What is being charged</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Service</th>
              <th scope="col" className="num">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i}>
                <td className="invoice-date">{l.serviceDate ? dayDate(l.serviceDate) : ""}</td>
                <td>
                  <span className="pre-line">{l.description}</span>
                  <br />
                  <span className="hint">
                    {formatQuantity(l.quantityHundredths)} × {formatCents(l.unitCents)}
                    {l.taxable && " · taxed"}
                  </span>
                </td>
                <td className="num">{formatCents(l.amountCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totals">
          {inv.taxCents > 0 && (
            <>
              <dt>Subtotal</dt>
              <dd>{formatCents(inv.subtotalCents)}</dd>
              <dt>Sales tax ({(inv.taxRateBps / 100).toFixed(2)}%)</dt>
              <dd>{formatCents(inv.taxCents)}</dd>
            </>
          )}
          <dt>Total</dt>
          <dd>{formatCents(inv.totalCents)}</dd>
          {activePayments.map((p) => (
            <div key={p.id} style={{ display: "contents" }}>
              <dt>
                Paid {shortDate(p.date)} by {payLabel(p)}
                {p.reference && ` (${p.reference})`}
              </dt>
              <dd>−{formatCents(p.amountCents)}</dd>
            </div>
          ))}
          <dt className="total">Amount due</dt>
          <dd className="total">{formatCents(inv.state === "draft" ? inv.totalCents : inv.balanceCents)}</dd>
        </dl>
        {inv.note && <p className="pre-line">{inv.note}</p>}
        {inv.business.howToPay && (
          <div>
            <h2 className="invoice-label">How to pay</h2>
            <p className="pre-line" style={{ margin: 0 }}>
              {inv.business.howToPay}
            </p>
          </div>
        )}
        {(inv.business.footer || inv.business.phone) && (
          <p className="muted" style={{ textAlign: "center", margin: 0 }}>
            {inv.business.footer}
            {inv.business.footer && inv.business.phone && " · "}
            {inv.business.phone && `Questions? ${ReachBy(inv.business.phoneVia, inv.business.phone)}.`}
          </p>
        )}
      </article>

      {inv.lines.some((l) => l.privateNote) && (
        <section className="card stack no-print" aria-labelledby="private-notes-title">
          <h2 id="private-notes-title">Private notes</h2>
          <p className="hint">Only you see these. They're not on the invoice you send or print.</p>
          <ul className="visit-list">
            {inv.lines.map((l, i) =>
              l.privateNote ? (
                <li key={i}>
                  <strong>
                    Line {i + 1}
                    {l.serviceDate ? ` · ${dayDate(l.serviceDate)}` : ""} · {l.description}
                  </strong>
                  <br />
                  <span className="pre-line">{l.privateNote}</span>
                </li>
              ) : null,
            )}
          </ul>
        </section>
      )}

      {canWrite && inv.state === "sent" && inv.balanceCents > 0 && (
        <section className="card stack no-print" aria-labelledby="paylink-title">
          <h2 id="paylink-title">Pay by card link</h2>
          {payLink === undefined ? (
            <>
              <p className="hint" style={{ margin: 0 }}>Emailed invoices include it. Get it here to send by text, or to a different address.</p>
              <div>
                <button className="btn btn-secondary" onClick={showPayLink}>
                  Show the link
                </button>
              </div>
            </>
          ) : payLink ? (
            <>
              <Field label="The client's pay link" value={payLink} readOnly onFocus={(e) => e.currentTarget.select()} />
              <div>
                <button className="btn btn-secondary" onClick={copyPayLink}>
                  Copy the link
                </button>
              </div>
            </>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              Card payments for invoices are off. Connect Stripe (More, then Sell gift certificates online) and turn on Pay by card in invoice settings.
            </p>
          )}
        </section>
      )}

      {inv.payments.length > 0 && (
        <section className="card stack no-print" aria-labelledby="payments-title">
          <h2 id="payments-title">Payments</h2>
          <ul className="visit-list">
            {inv.payments.map((p) => {
              const what = `${formatCents(p.amountCents)} on ${longDate(p.date)}`;
              return (
                <li key={p.id} className="row" style={{ justifyContent: "space-between" }}>
                  <span>
                    <strong>{formatCents(p.amountCents)}</strong> · {payLabel(p)}
                    {p.feeCents ? ` (plus ${formatCents(p.feeCents)} credit card surcharge)` : ""}
                    {p.reference && ` · ${p.reference}`} · {shortDate(p.date)}
                    {p.removed && <span className="badge"> {p.method === "card_online" ? "Refunded" : "Removed"}</span>}
                  </span>
                  {canWrite && !p.removed && p.method === "card_online" && isOwner && (
                    <span className="row">
                      {refunding === p.id ? (
                        <>
                          <span>Give {formatCents(p.amountCents)} back to the client's card through Stripe? This can't be undone.</span>
                          <button className="btn btn-danger" onClick={() => refundCard(p.id, p.amountCents)} disabled={busy}>
                            Yes, refund<span className="visually-hidden"> {what}</span>
                          </button>
                          <button className="btn btn-secondary" onClick={() => setRefunding(null)}>
                            Keep it
                          </button>
                        </>
                      ) : (
                        <button className="btn btn-secondary" onClick={() => setRefunding(p.id)}>
                          Refund through Stripe<span className="visually-hidden"> payment of {what}</span>
                        </button>
                      )}
                    </span>
                  )}
                  {canWrite && !p.removed && p.method !== "card_online" && (
                    <span className="row">
                      {removing === p.id ? (
                        <>
                          <span>Remove it (entered by mistake, or the check bounced)?</span>
                          <button className="btn btn-danger" onClick={() => removePayment(p.id, p.amountCents)} disabled={busy}>
                            Yes, remove<span className="visually-hidden"> {what}</span>
                          </button>
                          <button className="btn btn-secondary" onClick={() => setRemoving(null)}>
                            Keep it
                          </button>
                        </>
                      ) : (
                        <button className="btn btn-secondary" onClick={() => setRemoving(p.id)}>
                          Remove<span className="visually-hidden"> payment of {what}</span>
                        </button>
                      )}
                    </span>
                  )}
                  {(p.photos.length > 0 || (canWrite && !p.removed)) && (
                    <PaymentPhotos url={invoicePhotosUrl(business.id, inv.id, p.id)} photos={p.photos} what={what} canAdd={canWrite && !p.removed} canRemove={canWrite} onChange={load} />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
