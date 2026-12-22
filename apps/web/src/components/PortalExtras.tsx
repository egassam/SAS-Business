import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatCents, PAYMENT_METHOD_LABELS, onlineTypeLabel, type PaymentMethod } from "@sas/core";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { SurchargeReview, type SurchargeQuote } from "./SurchargeReview";
import { api, ApiError, downloadFile } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";
import { useStripeCard } from "../lib/use-stripe-card";

/** What the signed-in clients owe (client portal, part 2: owner, 2026-12-13). */
export interface Owed {
  invoices: Array<{ id: string; clientId: string; clientName: string; number: string; date: string; dueDate: string; balanceCents: number; carriedOver: boolean }>;
  fees: Array<{ id: string; clientId: string; clientName: string; kind: "no_show" | "late_cancel"; date: string; cents: number }>;
  invoicesByCard: boolean;
  feesByCard: boolean;
  publishableKey: string | null;
  surchargeNotice: string | null;
  /** Card, plus a bank account (us_bank_account) and Cash App Pay (cashapp) where the business takes them. */
  methodTypes?: string[];
  /** Charges paid from a bank account and still clearing. */
  feesPendingCents?: number;
}

type FeeResult =
  | { status: "paid"; receiptId: string }
  | { status: "action"; attemptId: string; clientSecret: string }
  | { status: "failed"; message: string }
  | { status: "pending"; message: string };

const errText = (err: unknown, fallback: string) => (err instanceof ApiError || err instanceof Error ? err.message : fallback);
const feeName = (kind: string) => (kind === "no_show" ? "No-show fee" : "Late-cancel fee");

/** "What you owe": invoices (paid on their own pay page) and no-show or late-cancel fees (paid here). */
export function OwedSection(props: {
  slug: string;
  owed: Owed;
  several: boolean;
  contact: string;
  signedOut: (err: unknown) => boolean;
  reload: () => Promise<void>;
  onReceipt: (id: string) => void;
  returnKey: string;
}) {
  const { slug, owed, several } = props;
  const [error, setError] = useState<string | null>(null);
  const [paidReceipt, setPaidReceipt] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  // Fees grouped by person: each person's fees are paid together.
  const people = [...new Set(owed.fees.map((f) => f.clientId))].map((id) => ({ id, name: owed.fees.find((f) => f.clientId === id)!.clientName, fees: owed.fees.filter((f) => f.clientId === id) }));

  async function payInvoice(invoiceId: string) {
    setError(null);
    try {
      const r = await api<{ path: string }>(`/api/portal/${slug}/invoice-pay`, { body: { invoiceId } });
      sessionStorage.setItem(props.returnKey, `/portal/${slug}`);
      window.location.assign(r.path);
    } catch (err) {
      if (!props.signedOut(err)) setError(errText(err, "That didn't work. Please try again."));
    }
  }

  if (!owed.invoices.length && !owed.fees.length && !paidReceipt) return null;
  return (
    <section className="card stack" aria-labelledby="owed-title">
      <h2 id="owed-title">What you owe</h2>
      {paidReceipt && (
        <div className="stack">
          <Alert kind="success">Thank you! Your payment went through. A receipt is on its way by email.</Alert>
          <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => props.onReceipt(paidReceipt)}>
            View the receipt
          </button>
        </div>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      {sent && <Alert kind="info">{sent}</Alert>}
      {!sent && (owed.feesPendingCents ?? 0) > 0 && (
        <Alert kind="info">Bank payment pending: {formatCents(owed.feesPendingCents!)} was sent from a bank account and is clearing (3 to 5 business days). It counts as paid once it clears.</Alert>
      )}
      {!owed.invoices.length && !owed.fees.length ? (
        <p className="muted">Nothing is owed. Thank you!</p>
      ) : (
        <>
          {owed.invoices.length > 0 && (
            <ul className="visit-list">
              {owed.invoices.map((i) => (
                <li key={i.id} className="stack">
                  <div>
                    <strong style={{ display: "block" }}>
                      {formatCents(i.balanceCents)} · {i.carriedOver ? "Balance carried over" : `Invoice ${i.number}`}
                    </strong>
                    <span className="hint" style={{ display: "block" }}>
                      {i.carriedOver ? `Invoice ${i.number}, as of ${shortDate(i.date)}` : `Due ${longDate(i.dueDate)}`}
                      {several && ` · for ${i.clientName}`}
                    </span>
                  </div>
                  {owed.invoicesByCard ? (
                    <button className="btn" type="button" style={{ justifySelf: "start" }} onClick={() => payInvoice(i.id)}>
                      Pay {formatCents(i.balanceCents)}
                      <span className="visually-hidden">{` for invoice ${i.number}`}</span>
                    </button>
                  ) : (
                    <span className="hint">To pay, {props.contact}.</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {people.map((p) => (
            <FeePay
              key={p.id}
              slug={slug}
              owed={owed}
              person={p}
              several={several}
              contact={props.contact}
              signedOut={props.signedOut}
              onPaid={async (receiptId) => {
                setPaidReceipt(receiptId);
                await props.reload();
              }}
              onSent={async (message) => {
                setSent(message);
                await props.reload();
              }}
            />
          ))}
        </>
      )}
    </section>
  );
}

function FeePay(props: {
  slug: string;
  owed: Owed;
  person: { id: string; name: string; fees: Owed["fees"] };
  several: boolean;
  contact: string;
  signedOut: (err: unknown) => boolean;
  onPaid: (receiptId: string) => Promise<void>;
  onSent: (message: string) => Promise<void>;
}) {
  const { slug, owed, person } = props;
  const total = person.fees.reduce((t, f) => t + f.cents, 0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<(SurchargeQuote & { tokenId: string }) | null>(null);
  const card = useStripeCard(open ? owed.publishableKey : null, total, false, owed.methodTypes);
  const choices = (owed.methodTypes?.length ?? 0) > 1;
  const pending = (owed.feesPendingCents ?? 0) > 0;
  const formTitle = `fee-pay-${person.id}`;
  const surcharged = !!owed.surchargeNotice;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!card.ready) return setError(choices ? "Enter your payment details." : "Enter your card details.");
    setBusy(true);
    setError(null);
    try {
      const tokenId = await card.token();
      if (surcharged) {
        const q = await api<SurchargeQuote>(`/api/portal/${slug}/fees/quote`, { body: { clientId: person.id, confirmationTokenId: tokenId } });
        // A bank account, Cash App or a card without a surcharge: pay now.
        if (q.feeCents > 0) {
          setQuote({ tokenId, ...q });
          setBusy(false);
          return;
        }
      }
      await pay(tokenId, total, total);
    } catch (err) {
      if (!props.signedOut(err)) setError(errText(err, "The payment didn't go through. Please try again."));
      setBusy(false);
    }
  }

  async function pay(tokenId: string, amountCents: number, totalCents: number) {
    setBusy(true);
    setError(null);
    try {
      let r = await api<FeeResult>(`/api/portal/${slug}/fees/pay`, { body: { clientId: person.id, confirmationTokenId: tokenId, expectedCents: amountCents, expectedTotalCents: totalCents } });
      if (r.status === "action") {
        await card.confirm(r.clientSecret);
        r = await api<FeeResult>(`/api/portal/${slug}/fees/${r.attemptId}/finish`, { body: {} });
      }
      if (r.status === "paid") {
        setOpen(false);
        setQuote(null);
        await props.onPaid(r.receiptId);
      } else if (r.status === "pending") {
        setOpen(false);
        setQuote(null);
        await props.onSent(r.message);
      } else {
        setQuote(null);
        setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Reload this page in a few minutes.");
      }
    } catch (err) {
      setQuote(null);
      if (!props.signedOut(err)) setError(errText(err, "The payment didn't go through. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <ul className="visit-list">
        {person.fees.map((f) => (
          <li key={f.id}>
            <strong style={{ display: "block" }}>
              {formatCents(f.cents)} · {feeName(f.kind)}
            </strong>
            <span className="hint" style={{ display: "block" }}>
              For the missed appointment on {longDate(f.date)}
              {props.several && ` · ${person.name}`}
            </span>
          </li>
        ))}
      </ul>
      {!owed.feesByCard ? (
        <p className="hint">To pay, {props.contact}.</p>
      ) : pending ? null : !open ? (
        <button className="btn" type="button" style={{ justifySelf: "start" }} onClick={() => setOpen(true)}>
          Pay {formatCents(total)}{choices ? "" : " by card"}
          {props.several && <span className="visually-hidden">{` for ${person.name}`}</span>}
        </button>
      ) : (
        <>
          <form className="stack" onSubmit={submit} noValidate aria-labelledby={formTitle}>
            <h3 id={formTitle}>Pay {formatCents(total)}{choices ? "" : " by card"}{props.several ? ` for ${person.name}` : ""}</h3>
            <p className="hint">
              {choices
                ? `Paid securely through Stripe; your card or account number never reaches the business.${owed.methodTypes!.includes("us_bank_account") ? " A bank payment takes 3 to 5 business days to clear." : ""}`
                : "Paid securely through Stripe; your card number never reaches the business."}
            </p>
            {owed.surchargeNotice && <p className="hint">{owed.surchargeNotice} You'll see the total before you pay.</p>}
            <fieldset disabled={!!quote} style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="visually-hidden">{choices ? "Payment details" : "Card details"}</legend>
              <div ref={card.ref} />
            </fieldset>
            {(error || card.error) && <Alert kind="error">{error ?? card.error}</Alert>}
            {!quote && (
              <div className="row">
                <button className="btn" type="submit" disabled={busy}>
                  {busy ? (surcharged ? "Checking…" : "Paying…") : surcharged ? "Review" : `Pay ${formatCents(total)}`}
                </button>
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => { setOpen(false); setError(null); }}>
                  Cancel
                </button>
              </div>
            )}
          </form>
          {quote && (
            <SurchargeReview
              itemLabel={person.fees.length === 1 ? feeName(person.fees[0]!.kind) : `${person.fees.length} fees`}
              quote={quote}
              busy={busy}
              onPay={() => pay(quote.tokenId, quote.amountCents, quote.totalCents)}
              onBack={() => setQuote(null)}
            />
          )}
        </>
      )}
    </div>
  );
}

interface ReceiptData {
  id: string;
  number: number;
  date: string;
  business: string;
  clientName: string;
  logoUrl: string | null;
  lines: Array<{ name: string; quantity: number; amountCents: number; surcharge: boolean }>;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  taxRateBps: number;
  tipCents: number;
  totalCents: number;
  payments: Array<{ method: string; amountCents: number; onlineType?: string | null }>;
  refunds: Array<{ date: string; amountCents: number }>;
}

const methodLabel = (m: string, onlineType?: string | null) => (m === "card_online" ? onlineTypeLabel(onlineType) : (PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? "Other"));

/** One receipt: print it, download the PDF, or email it to yourself. */
export function PortalReceipt(props: { slug: string; receiptId: string; onBack: () => void; signedOut: (err: unknown) => boolean }) {
  const { slug, receiptId } = props;
  const [r, setR] = useState<ReceiptData | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    api<ReceiptData>(`/api/portal/${slug}/receipts/${receiptId}`)
      .then(setR)
      .catch((err) => {
        if (!props.signedOut(err)) setMessage({ kind: "error", text: errText(err, "The receipt couldn't be loaded.") });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, receiptId]);
  useEffect(() => {
    if (r) headingRef.current?.focus();
  }, [r]);

  async function email() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api<{ sentTo: string }>(`/api/portal/${slug}/receipts/${receiptId}/email`, { body: {} });
      setMessage({ kind: "success", text: `Sent to ${res.sentTo}.` });
    } catch (err) {
      if (!props.signedOut(err)) setMessage({ kind: "error", text: errText(err, "The receipt couldn't be emailed. Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="no-print">
        <button className="btn btn-secondary" type="button" onClick={props.onBack}>
          Back to your client portal
        </button>
      </div>
      {message && (
        <div className="no-print">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}
      {!r ? (
        !message && <p role="status">Loading…</p>
      ) : (
        <>
          <article className="card receipt" aria-labelledby="portal-receipt-title">
            <header className="receipt-head">
              {r.logoUrl && <img src={r.logoUrl} alt="" className="business-logo" />}
              <h2 id="portal-receipt-title" ref={headingRef} tabIndex={-1} style={{ margin: 0, fontSize: "1.2rem" }}>
                {r.business}
              </h2>
              <span className="muted">
                Receipt #{r.number} · {longDate(r.date)}
              </span>
              {r.clientName && <span>For {r.clientName}</span>}
            </header>
            <table>
              <caption className="visually-hidden">Items</caption>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col" className="num">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.lines.filter((l) => !l.surcharge).map((l, i) => (
                  <tr key={i}>
                    <td style={{ overflowWrap: "anywhere" }}>
                      {l.name}
                      {l.quantity > 1 && ` × ${l.quantity}`}
                    </td>
                    <td className="num">{formatCents(l.amountCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="totals">
              <div>
                <dt>Subtotal</dt>
                <dd>{formatCents(r.subtotalCents)}</dd>
              </div>
              {r.discountCents > 0 && (
                <div>
                  <dt>Discount</dt>
                  <dd>−{formatCents(r.discountCents)}</dd>
                </div>
              )}
              {r.taxCents > 0 && (
                <div>
                  <dt>Tax ({(r.taxRateBps / 100).toFixed(2)}%)</dt>
                  <dd>{formatCents(r.taxCents)}</dd>
                </div>
              )}
              {r.tipCents > 0 && (
                <div>
                  <dt>Tip</dt>
                  <dd>{formatCents(r.tipCents)}</dd>
                </div>
              )}
              {r.lines.filter((l) => l.surcharge).map((l, i) => (
                <div key={i}>
                  <dt>{l.name}</dt>
                  <dd>{formatCents(l.amountCents)}</dd>
                </div>
              ))}
              <div>
                <dt className="total">Total</dt>
                <dd className="total">{formatCents(r.totalCents)}</dd>
              </div>
              {r.payments.map((p, i) => (
                <div key={`p${i}`}>
                  <dt>Paid: {methodLabel(p.method, p.onlineType)}</dt>
                  <dd>{formatCents(p.amountCents)}</dd>
                </div>
              ))}
              {r.refunds.map((f, i) => (
                <div key={`f${i}`}>
                  <dt>Refunded {shortDate(f.date)}</dt>
                  <dd>−{formatCents(f.amountCents)}</dd>
                </div>
              ))}
            </dl>
          </article>
          <div className="row no-print">
            <button className="btn" type="button" onClick={() => window.print()}>
              Print
            </button>
            <a
              className="btn btn-secondary"
              href={`/api/portal/${slug}/receipts/${receiptId}/pdf`}
              onClick={(e) => {
                e.preventDefault();
                setMessage(null);
                downloadFile(`/api/portal/${slug}/receipts/${receiptId}/pdf`, "receipt.pdf").catch((err) => {
                  if (!props.signedOut(err)) setMessage({ kind: "error", text: errText(err, "The PDF couldn't be downloaded. Please try again.") });
                });
              }}
            >
              Download PDF
            </a>
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={email}>
              {busy ? "Sending…" : "Email me this receipt"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Change the email address: a code goes to the new address; the old one is told. */
export function EmailChange(props: { slug: string; email: string; several: boolean; signedOut: (err: unknown) => boolean; onChanged: () => Promise<void> }) {
  const { slug } = props;
  const [step, setStep] = useState<"show" | "enter" | "code">("show");
  const [next, setNext] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setMessage(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.trim())) return setFieldError("Enter the new email address, like name@example.com.");
    setFieldError(undefined);
    setBusy(true);
    try {
      const r = await api<{ sentTo: string }>(`/api/portal/${slug}/email/code`, { body: { email: next.trim() } });
      setSentTo(r.sentTo);
      setCode("");
      setStep("code");
    } catch (err) {
      if (!props.signedOut(err)) setMessage({ kind: "error", text: errText(err, "The code wasn't sent. Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      const r = await api<{ email: string }>(`/api/portal/${slug}/email/confirm`, { body: { code } });
      setStep("show");
      setNext("");
      await props.onChanged();
      setMessage({ kind: "success", text: `Your email address is now ${r.email}.` });
    } catch (err) {
      if (!props.signedOut(err)) setMessage({ kind: "error", text: errText(err, "That didn't work. Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="email-title">
      <h2 id="email-title">Your email address</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p style={{ overflowWrap: "anywhere", margin: 0 }}>
        {props.email}
        {props.several && <span className="hint"> (for everyone on this page)</span>}
      </p>
      {step === "show" && (
        <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => { setStep("enter"); setMessage(null); }}>
          Change email address
        </button>
      )}
      {step === "enter" && (
        <form className="stack" onSubmit={sendCode} noValidate>
          <Field label="New email address" type="email" inputMode="email" autoComplete="email" value={next} onChange={(e) => setNext(e.target.value)} error={fieldError} autoFocus />
          <p className="hint">We'll email a 6-digit code to the new address to make sure it's yours.</p>
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Email me a code"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => { setStep("show"); setFieldError(undefined); }}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {step === "code" && (
        <form className="stack" onSubmit={confirm} noValidate>
          <p role="status">We sent a 6-digit code to {sentTo}. It works for 10 minutes.</p>
          <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <div className="row">
            <button className="btn" type="submit" disabled={busy || code.length !== 6}>
              {busy ? "Saving…" : "Confirm new email"}
            </button>
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => sendCode()}>
              Send a new code
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setStep("show")}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
