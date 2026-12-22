import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import QRCode from "qrcode";
import { LATER_PAID_METHODS, LATER_REASON_LABELS, PAYMENT_METHOD_LABELS, formatCents, type LaterPaidMethod } from "@sas/core";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { laterCharges, type LaterCharge } from "../lib/pos";
import { Alert } from "./Alert";

/**
 * Cards to charge (owner, 2026-12-20): sales finished with "Card, charge later" while card payments were down.
 * Each can be paid by a pay link (emailed, or copied to text, or scanned here), or marked paid another way.
 * On Sales it lists them all; at checkout, the chosen client's (so they can pay at their next visit).
 * Shows nothing when there are none.
 */
export function CardsToCharge({ businessId, clientId, stripeConnected, canWriteOff = false, onChange }: { businessId: string; clientId?: string; stripeConnected: boolean; /** Owners: a card that will never be paid can be written off. */ canWriteOff?: boolean; onChange?: () => void }) {
  const [charges, setCharges] = useState<LaterCharge[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [link, setLink] = useState<{ id: string; url: string; svg: string } | null>(null);
  const [paying, setPaying] = useState<string | null>(null);
  const [writingOff, setWritingOff] = useState<string | null>(null);
  const [method, setMethod] = useState<LaterPaidMethod>("card_external");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    laterCharges
      .list(businessId, clientId)
      .then((r) => setCharges(r.charges))
      .catch(() => setCharges([]));
  }, [businessId, clientId]);
  useEffect(() => {
    setMessage(null);
    setLink(null);
    setPaying(null);
    setWritingOff(null);
    load();
  }, [load]);

  // From the home screen card or the morning email: show the list once it's here.
  const shown = !!charges?.length;
  useEffect(() => {
    if (shown && !clientId && window.location.hash === "#cards-to-charge") document.getElementById("cards-to-charge")?.scrollIntoView();
  }, [shown, clientId]);

  if (!charges || (!charges.length && !message)) return null;
  const atCheckout = !!clientId;
  const name = (c: LaterCharge) => (atCheckout ? `receipt #${c.receiptNumber}` : `${c.clientName ?? "a client"}, receipt #${c.receiptNumber}`);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ kind: "success", text: await work() });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const email = (c: LaterCharge) =>
    run(async () => {
      await laterCharges.email(businessId, c.id);
      load();
      return `Pay link for ${formatCents(c.amountCents)} emailed to the client.`;
    });

  const copy = (c: LaterCharge) =>
    run(async () => {
      const { url } = await laterCharges.link(businessId, c.id);
      setLink({ id: c.id, url, svg: await QRCode.toString(url, { type: "svg", margin: 4 }) });
      try {
        await navigator.clipboard.writeText(url);
        return "Pay link copied. Paste it in a text to the client.";
      } catch {
        return "Pay link ready below. Select it and copy it.";
      }
    });

  const markPaid = (c: LaterCharge) =>
    run(async () => {
      await laterCharges.paid(businessId, c.id, method, method === "check" ? reference.trim() : undefined);
      setPaying(null);
      setReference("");
      if (link?.id === c.id) setLink(null);
      load();
      onChange?.();
      return `Marked paid: ${formatCents(c.amountCents)} by ${PAYMENT_METHOD_LABELS[method]}.`;
    });

  const writeOff = (c: LaterCharge) =>
    run(async () => {
      await laterCharges.writeOff(businessId, c.id);
      setWritingOff(null);
      if (link?.id === c.id) setLink(null);
      load();
      onChange?.();
      return `Written off: ${formatCents(c.amountCents)}. If it's paid after all, open receipt #${c.receiptNumber} to put it back.`;
    });

  const title = atCheckout ? "Card to charge from an earlier visit" : "Cards to charge";
  return (
    <section className={atCheckout ? "alert alert-caution stack" : "card stack"} aria-labelledby="cards-to-charge-title" id="cards-to-charge">
      <h2 id="cards-to-charge-title" style={{ margin: 0 }}>
        {title}
      </h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {charges.length > 0 && (
        <p className="hint" style={{ margin: 0 }}>
          {atCheckout
            ? "This client's card couldn't be charged at an earlier visit. Collect it now: they can scan the pay link, or pay another way."
            : "Sales finished with Card, charge later. Send the pay link, or mark it paid when it's paid another way."}
        </p>
      )}
      <ul className="visit-list">
        {charges.map((c) => (
          <li key={c.id} className="stack" style={{ gap: "0.5rem" }}>
            <span>
              <strong>{atCheckout ? `Receipt #${c.receiptNumber}` : (c.clientName ?? "Client")}</strong> · {formatCents(c.amountCents)}
              <span className="hint" style={{ display: "block" }}>
                {atCheckout ? "" : `Receipt #${c.receiptNumber}, `}
                {shortDate(c.saleDate)}. {LATER_REASON_LABELS[c.reason]}
                {c.takenBy ? `, taken by ${c.takenBy}` : ""}.{c.emailedAt ? " Pay link emailed." : ""}
              </span>
            </span>
            {c.paying ? (
              <p role="status" style={{ margin: 0 }}>
                The client is paying the link right now.
              </p>
            ) : (
              <div className="row">
                {stripeConnected && c.hasEmail && (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => email(c)}>
                    {c.emailedAt ? "Email pay link again" : "Email pay link"}
                  </button>
                )}
                {stripeConnected && (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => copy(c)}>
                    {atCheckout ? "Show pay link" : "Copy pay link"}
                  </button>
                )}
                {paying !== c.id && (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setPaying(c.id)}>
                    Paid another way
                  </button>
                )}
                {canWriteOff && !atCheckout && writingOff !== c.id && (
                  <button type="button" className="btn btn-secondary" disabled={busy} aria-label={`Write off: ${name(c)}`} onClick={() => setWritingOff(c.id)}>
                    Write off
                  </button>
                )}
                {!atCheckout && <Link to={`/sales/${c.saleId}`}>See receipt #{c.receiptNumber}</Link>}
              </div>
            )}
            {writingOff === c.id && !c.paying && (
              <div className="stack" role="group" aria-label={`Write off: ${name(c)}`}>
                <p style={{ margin: 0 }}>
                  Give up on collecting {formatCents(c.amountCents)}? The client no longer owes it, the pay link stops working, and it goes in your books as a bad debt today. You can put it back from the receipt.
                </p>
                <div className="row">
                  <button type="button" className="btn btn-danger" disabled={busy} onClick={() => writeOff(c)}>
                    Yes, write it off
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setWritingOff(null)}>
                    Keep it
                  </button>
                </div>
              </div>
            )}
            {link?.id === c.id && (
              <div className="stack">
                <label htmlFor={`pay-link-${c.id}`}>Pay link for {name(c)}</label>
                <input id={`pay-link-${c.id}`} readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
                <p className="hint" style={{ margin: 0 }}>
                  Works for 14 days. Or the client points their phone's Camera app at this code to pay now.
                </p>
                <div className="qr" role="img" aria-label={`QR code to pay ${formatCents(c.amountCents)} by card`} dangerouslySetInnerHTML={{ __html: link.svg }} />
              </div>
            )}
            {paying === c.id && !c.paying && (
              // Not a form of its own: at checkout it sits inside the sale's form.
              <div className="stack" role="group" aria-label={`Paid another way: ${name(c)}`}>
                <label htmlFor={`later-method-${c.id}`}>How was {formatCents(c.amountCents)} paid?</label>
                <select id={`later-method-${c.id}`} value={method} onChange={(e) => setMethod(e.target.value as LaterPaidMethod)}>
                  {LATER_PAID_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
                {method === "check" && (
                  <>
                    <label htmlFor={`later-ref-${c.id}`}>Check number (optional)</label>
                    <input
                      id={`later-ref-${c.id}`}
                      value={reference}
                      maxLength={60}
                      onChange={(e) => setReference(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          markPaid(c);
                        }
                      }}
                    />
                  </>
                )}
                <div className="row">
                  <button type="button" className="btn" disabled={busy} onClick={() => markPaid(c)}>
                    Mark paid
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setPaying(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** On the home screen, for anyone who takes sales: cards still to charge. Hidden when none. */
export function CardsToChargeCard({ businessId }: { businessId: string }) {
  const [s, setS] = useState<{ count: number; cents: number } | null>(null);
  useEffect(() => {
    laterCharges.summary(businessId).then(setS).catch(() => setS(null));
  }, [businessId]);
  if (!s || !s.count) return null;
  return (
    <section className="card stack" aria-labelledby="cards-to-charge-card-title">
      <h2 id="cards-to-charge-card-title">
        {s.count} {s.count === 1 ? "card" : "cards"} to charge, {formatCents(s.cents)}
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        Sales finished while card payments were down. Send the pay links, or mark them paid.
      </p>
      <Link className="btn btn-block" to="/sales#cards-to-charge">
        See cards to charge
      </Link>
    </section>
  );
}
