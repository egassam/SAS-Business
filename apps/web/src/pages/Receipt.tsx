import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, formatCents, parseDollars, type PaymentMethod } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { NextVisit } from "../components/NextVisit";
import { PaymentPhotos } from "../components/PaymentPhotos";
import { PortalRefund } from "../components/PortalRefund";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, shortDate } from "../lib/dates";
import { salePhotosUrl } from "../lib/payment-photos";
import { laterCharges, pos, type Receipt as ReceiptData } from "../lib/pos";

const label = (m: string) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m;

/** A printable receipt, with refunds. */
export function Receipt() {
  const { saleId } = useParams();
  const [params] = useSearchParams();
  const { business } = useCurrentBusiness();
  const [r, setR] = useState<ReceiptData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>("cash");
  const [refundText, setRefundText] = useState("");
  const [reason, setReason] = useState("");
  const [confirmOrderRefund, setConfirmOrderRefund] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
  const [confirmRemoveTest, setConfirmRemoveTest] = useState(false);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(params.get("new") ? { kind: "success", text: "Sale complete." } : null);

  const load = useCallback(() => {
    if (!business || !saleId) return;
    pos.receipt(business.id, saleId).then(setR).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the receipt."));
  }, [business, saleId]);
  useEffect(load, [load]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !r) return <p role="status">Loading…</p>;
  const left = r.totalCents - r.refundedCents;
  const canSell = business.permissions.includes("sales:write");
  const isOwner = business.permissions.includes("business:manage");
  const online = r.onlineOrder;
  // A card paid online goes back through Stripe, never recorded by hand: a gift certificate order with
  // "Refund this order"; a card paid by QR code at checkout here, by owners and admins.
  const cardBack = isOwner ? r.cardRefundableCents : 0;
  const handMethods: PaymentMethod[] = [...(cardBack > 0 ? (["card_online"] as PaymentMethod[]) : []), ...PAYMENT_METHODS.filter((m) => m !== "card_online" && m !== "later")];
  // Card, charge later: nothing to give back until it's paid.
  const laterOpen = r.laterCharge?.status === "open";
  const writtenOff = r.laterCharge?.status === "written_off";

  async function putBack() {
    setMessage(null);
    setBusy(true);
    try {
      await laterCharges.writeOff(business!.id, r!.laterCharge!.id, true);
      setMessage({ kind: "success", text: "It's back on Cards to charge (Sales)." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Couldn't put it back. Try again." });
    } finally {
      setBusy(false);
    }
  }

  async function refundOrder() {
    setMessage(null);
    setBusy(true);
    try {
      const res = await api<{ refundedCents: number; alreadyInStripe?: boolean }>(`/api/businesses/${business!.id}/sales/${r!.id}/refund-online-order`, { body: {} });
      setMessage({
        kind: "success",
        text: res.alreadyInStripe
          ? `Stripe says this payment was already refunded, so ${formatCents(res.refundedCents)} is now recorded as refunded to the card, and the gift certificate is void.`
          : `${formatCents(res.refundedCents)} refunded to the buyer's card through Stripe, and the gift certificate is void. Stripe's refunds take 5 to 10 days to reach the card.`,
      });
      setConfirmOrderRefund(false);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The refund didn't go through. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  }

  async function removeTest() {
    setMessage(null);
    setBusy(true);
    try {
      await api(`/api/businesses/${business!.id}/sales/${r!.id}/remove-test-order`, { body: {} });
      navigate("/sales", { state: { removedTest: r!.receiptNumber } });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "It wasn't removed. Nothing was changed." });
      setConfirmRemoveTest(false);
    } finally {
      setBusy(false);
    }
  }

  async function undoRefund(refundId: string, cents: number) {
    setMessage(null);
    setBusy(true);
    try {
      await api(`/api/businesses/${business!.id}/sales/${r!.id}/refunds/${refundId}/undo`, { body: {} });
      setMessage({ kind: "success", text: `The ${formatCents(cents)} refund is undone and no longer counts in your totals.` });
      setConfirmUndo(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not undo the refund." });
    } finally {
      setBusy(false);
    }
  }

  async function refund(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const cents = parseDollars(refundText);
    if (!cents) return setMessage({ kind: "error", text: "Enter the amount to refund." });
    setBusy(true);
    try {
      await api(`/api/businesses/${business!.id}/sales/${r!.id}/refund`, { body: { method: refundMethod, amountCents: cents, reason } });
      setMessage({
        kind: "success",
        text: refundMethod === "card_online" ? `${formatCents(cents)} refunded to the client's card through Stripe. Refunds take 5 to 10 days to reach the card.` : `${formatCents(cents)} refunded by ${label(refundMethod)}.`,
      });
      setRefunding(false);
      setRefundText("");
      setReason("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The refund was not saved." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "36rem" }}>
      <div className="no-print">
        <PageTitle>{`Receipt #${r.receiptNumber}`}</PageTitle>
      </div>
      {message && (
        <div className="no-print">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}
      {r.changeCents > 0 && params.get("new") && (
        <p className="change-due no-print" role="status">
          Give change: <strong>{formatCents(r.changeCents)}</strong>
        </p>
      )}

      {r.rewards.map((w, i) =>
        w.forThisClient ? (
          <p key={i} className="card" style={{ margin: 0 }}>
            🎉 {r.clientName ? `${r.clientName} earned` : "Earned"} a {formatCents(w.cents)} loyalty reward, added to their account credit.
          </p>
        ) : (
          <p key={i} className="muted no-print" style={{ margin: 0 }}>
            The client who referred them earned a {formatCents(w.cents)} referral reward (added to their account credit).
          </p>
        ),
      )}
      {params.get("new") && r.clientId && r.clientName && business.permissions.includes("schedule:write") && (
        <NextVisit businessId={business.id} clientId={r.clientId} clientName={r.clientName} />
      )}

      {r.leftOut && (
        <div className="no-print">
          <Alert kind="info">This sale is in your other books, so it isn&rsquo;t counted in the books or reports here. To refund it here, put it back first: Accounting, Books, Sales in your other books.</Alert>
        </div>
      )}

      <article className="card receipt" aria-label={`Receipt number ${r.receiptNumber}`}>
        <header className="receipt-head">
          {business.branding.logoUrl && <img src={business.branding.logoUrl} alt="" className="business-logo" />}
          <strong>{business.branding.displayName}</strong>
          <span className="muted">
            Receipt #{r.receiptNumber} · {longDate(r.saleDate)}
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
            {r.lines.filter((l) => l.kind !== "surcharge").map((l, i) => (
              <tr key={i}>
                <td>
                  {l.name}
                  {l.kind === "package" && " (prepaid package)"}
                  {l.quantity > 1 && ` × ${l.quantity}`}
                </td>
                <td className="num">{formatCents(l.unitCents * l.quantity - l.discountCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totals">
          <dt>Subtotal</dt>
          <dd>{formatCents(r.subtotalCents)}</dd>
          {r.discountCents > 0 && (
            <>
              <dt>Discount</dt>
              <dd>−{formatCents(r.discountCents)}</dd>
            </>
          )}
          {r.taxCents > 0 && (
            <>
              <dt>Tax ({(r.taxRateBps / 100).toFixed(2)}%)</dt>
              <dd>{formatCents(r.taxCents)}</dd>
            </>
          )}
          {r.tipCents > 0 && (
            <>
              <dt>Tip</dt>
              <dd>{formatCents(r.tipCents)}</dd>
            </>
          )}
          {r.lines
            .filter((l) => l.kind === "surcharge")
            .map((l, i) => (
              <div key={`s${i}`} style={{ display: "contents" }}>
                <dt>{l.name}</dt>
                <dd>{formatCents(l.unitCents * l.quantity)}</dd>
              </div>
            ))}
          <dt className="total">Total</dt>
          <dd className="total">{formatCents(r.totalCents)}</dd>
          {r.payments.map((p, i) => (
            <div key={i} style={{ display: "contents" }}>
              <dt>
                {p.method === "package"
                  ? `Paid with 1 session of ${p.packageName ?? "a package"}`
                  : p.method === "gift"
                    ? `Paid by gift certificate …${p.giftLast4 ?? ""}`
                    : p.method === "later"
                      ? r.laterCharge?.status === "paid"
                        ? `Card, charge later: paid ${shortDate(r.laterCharge.paidDate!)} by ${label(r.laterCharge.paidMethod!)}`
                        : r.laterCharge?.status === "written_off"
                          ? `Card, charge later: never paid, written off ${shortDate(r.laterCharge.writtenOffOn!)}`
                          : "Card, charge later: still to charge"
                      : `Paid by ${label(p.method)}`}
                {p.method === "check" && p.reference && ` #${p.reference}`}
              </dt>
              <dd>{formatCents(p.amountCents)}</dd>
            </div>
          ))}
          {r.laterCharge?.status === "paid" && r.laterCharge.feeCents > 0 && (
            <>
              <dt>Credit card surcharge, paid with the pay link</dt>
              <dd>{formatCents(r.laterCharge.feeCents)}</dd>
            </>
          )}
          {r.changeCents > 0 && (
            <>
              <dt>Change</dt>
              <dd>{formatCents(r.changeCents)}</dd>
            </>
          )}
          {r.refunds.map((f, i) => (
            <div key={`r${i}`} style={{ display: "contents" }}>
              <dt>Refunded by {label(f.method)}</dt>
              <dd>−{formatCents(f.amountCents)}</dd>
            </div>
          ))}
        </dl>
        <p className="muted" style={{ textAlign: "center", margin: 0 }}>
          Thank you!
        </p>
        <PoweredBy />
      </article>

      {r.giftCertificates.length > 0 && (
        <section className="card stack no-print" aria-labelledby="gifts-title">
          <h2 id="gifts-title">Gift certificates sold</h2>
          <ul className="visit-list">
            {r.giftCertificates.map((g) => (
              <li key={g.id}>
                <Link to={`/gift-certificates/${g.id}`}>
                  Print or email the {formatCents(g.amountCents)} gift certificate for {g.recipient}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="row no-print">
        <button className="btn" onClick={() => window.print()}>
          Print or save as PDF
        </button>
        <Link className="btn btn-secondary" to="/sales">
          All sales
        </Link>
        {online?.canRefund && isOwner && !confirmOrderRefund && (
          <button className="btn btn-secondary" onClick={() => setConfirmOrderRefund(true)}>
            Refund this order
          </button>
        )}
        {laterOpen && canSell && (
          <p className="hint" style={{ margin: 0 }}>
            The card for this sale is still to charge. <Link to="/sales#cards-to-charge">See cards to charge</Link>. Refunds can be made once it's paid.
          </p>
        )}
        {writtenOff && business.permissions.includes("finance:write") && (
          <button className="btn btn-secondary" disabled={busy} onClick={putBack}>
            They paid after all: put it back
          </button>
        )}
        {canSell && left > 0 && !r.leftOut && !laterOpen && !writtenOff && !refunding && !online?.canRefund && !online?.refunded && (
          <button className="btn btn-secondary" onClick={() => setRefunding(true)}>
            Refund
          </button>
        )}
      </div>

      {r.photos && (r.photos.length > 0 || canSell) && (
        <section className="card stack no-print" aria-labelledby="photos-title">
          <h2 id="photos-title">Pictures of the payment</h2>
          <p className="hint" style={{ margin: 0 }}>
            A check or a payment screen, for example. Only for your records: the client never sees it.
          </p>
          <PaymentPhotos url={salePhotosUrl(business.id, r.id)} photos={r.photos} what={`${formatCents(r.totalCents)} on receipt #${r.receiptNumber}`} canAdd={canSell} canRemove={canSell} onChange={load} />
        </section>
      )}

      {r.portalPayment && (
        <PortalRefund businessId={business.id} saleId={r.id} payment={r.portalPayment} canRefund={business.role === "owner" || business.role === "admin"} onDone={load} />
      )}

      {isOwner && r.refunds.some((f) => f.canUndo) && (
        <section className="card stack no-print" aria-labelledby="undo-title">
          <h2 id="undo-title">Refund recorded by mistake?</h2>
          <p className="hint" style={{ margin: 0 }}>
            Undo a refund that was written down but never given back, such as one recorded twice. Only refunds written down by hand can be undone.
          </p>
          <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {r.refunds.filter((f) => f.canUndo).map((f) => (
              <li key={f.id} className="stack" style={{ gap: "0.5rem" }}>
                <span>
                  {formatCents(f.amountCents)} by {label(f.method)} on {longDate(f.date)}
                </span>
                {confirmUndo === f.id ? (
                  <div className="row">
                    <button className="btn" onClick={() => undoRefund(f.id, f.amountCents)} disabled={busy}>
                      {busy ? "Undoing…" : `Yes, undo ${formatCents(f.amountCents)}`}
                    </button>
                    <button className="btn btn-secondary" onClick={() => setConfirmUndo(null)} disabled={busy}>
                      Keep it
                    </button>
                  </div>
                ) : (
                  <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setConfirmUndo(f.id)}>
                    Undo the {formatCents(f.amountCents)} {label(f.method)} refund
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {online && !online.refunded && isOwner && (
        <section className="card stack no-print" aria-labelledby="test-title">
          <h2 id="test-title">Was this a test purchase?</h2>
          <p className="hint" style={{ margin: 0 }}>
            If it was paid with Stripe test keys, no real money was taken. Remove it and it's gone as if it never happened: the sale, the gift certificate and the order. The app checks with Stripe first and won't remove a real payment.
          </p>
          {confirmRemoveTest ? (
            <div className="row">
              <button className="btn" onClick={removeTest} disabled={busy}>
                {busy ? "Removing…" : `Yes, remove receipt #${r.receiptNumber}`}
              </button>
              <button className="btn btn-secondary" onClick={() => setConfirmRemoveTest(false)} disabled={busy}>
                Keep it
              </button>
            </div>
          ) : (
            <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setConfirmRemoveTest(true)}>
              Remove this test purchase
            </button>
          )}
        </section>
      )}

      {online?.refunded && (
        <p className="hint no-print">This online order was refunded through Stripe and its gift certificate is void.</p>
      )}
      {online && !online.refunded && !online.canRefund && online.problem && (
        <p className="hint no-print">Refund this order isn't available: {online.problem}</p>
      )}
      {online?.canRefund && !isOwner && (
        <p className="hint no-print">An owner or admin can refund this online order through Stripe.</p>
      )}

      {confirmOrderRefund && (
        <section className="card stack no-print" aria-labelledby="order-refund-title">
          <h2 id="order-refund-title">Refund this order?</h2>
          <p>
            All {formatCents(left)} goes back to the buyer's card through Stripe, and the gift certificate is voided so it can't be used. This can't be
            undone.
          </p>
          <div className="row">
            <button className="btn" onClick={refundOrder} disabled={busy}>
              {busy ? "Refunding…" : `Refund ${formatCents(left)}`}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setConfirmOrderRefund(false)} disabled={busy}>
              Cancel
            </button>
          </div>
        </section>
      )}

      {refunding && (
        <form className="card stack no-print" onSubmit={refund} noValidate>
          <h2>Refund</h2>
          <p>Up to {formatCents(left)} can be refunded. The sale itself stays on record.</p>
          {r.cardRefundableCents > 0 && !isOwner && <p className="hint">An owner or admin can send card money back through Stripe.</p>}
          <fieldset>
            <legend className="legend">Refunded how?</legend>
            <div className="method-grid">
              {handMethods.map((m) => (
                <label key={m} className="choice">
                  <input type="radio" name="refund-method" checked={refundMethod === m} onChange={() => setRefundMethod(m)} />
                  <span>{m === "card_online" ? `Back to the card through Stripe (up to ${formatCents(cardBack)})` : PAYMENT_METHOD_LABELS[m]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Refund amount in dollars" inputMode="decimal" value={refundText} onChange={(e) => setRefundText(e.target.value)} />
          <Field label="Reason (optional)" hint="Do not include health details." maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              {refundMethod === "card_online" ? "Refund to the card" : "Record refund"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setRefunding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
