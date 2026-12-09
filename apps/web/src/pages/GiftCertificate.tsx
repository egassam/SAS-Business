import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { MONEY_METHODS, PAYMENT_METHOD_LABELS, formatCents, giftLongDate, parseDollars } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { GiftCard } from "../components/GiftCard";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { gifts, type GiftCertificate as Gift } from "../lib/pos";

/** One gift certificate: the printable certificate itself, plus email and void. */
export function GiftCertificate() {
  const { giftId } = useParams();
  const { business } = useCurrentBusiness();
  const [g, setG] = useState<Gift | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [email, setEmail] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [voidMethod, setVoidMethod] = useState<(typeof MONEY_METHODS)[number]>("cash");
  const [voidText, setVoidText] = useState("");

  const load = useCallback(() => {
    if (!business || !giftId) return;
    gifts.get(business.id, giftId).then((r) => {
      setG(r);
      setEmail((cur) => cur || r.recipientEmail);
    }).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, [business, giftId]);
  useEffect(load, [load]);

  if (!business || !g) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>;

  async function send(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await api(`/api/businesses/${business!.id}/gift-certificates/${g!.id}/send`, { body: { email } });
      setMessage({ kind: "success", text: `Emailed to ${email}.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not send." });
    }
  }

  const isOwner = business.permissions.includes("business:manage");
  // Money goes back once: on the receipt (or through Stripe for an online order), never again here.
  const noMoneyBack = g.saleRefunded || g.boughtOnline;

  async function undoVoidRefund() {
    setMessage(null);
    try {
      await api(`/api/businesses/${business!.id}/gift-certificates/${g!.id}/undo-void-refund`, { body: {} });
      setMessage({ kind: "success", text: `Undone: the ${formatCents(g!.voidRefundCents)} no longer counts as given back. The certificate stays void.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not undo." });
    }
  }

  async function voidIt(e: FormEvent) {
    e.preventDefault();
    const cents = noMoneyBack ? 0 : parseDollars(voidText || "0");
    if (cents === null) return setMessage({ kind: "error", text: "Enter the amount to refund (0 if none)." });
    try {
      await api(`/api/businesses/${business!.id}/gift-certificates/${g!.id}/void`, { body: { method: voidMethod, amountCents: cents } });
      setMessage({ kind: "success", text: cents ? `Voided; ${formatCents(cents)} refunded.` : "Voided." });
      setVoiding(false);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not void." });
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "40rem" }}>
      <div className="no-print">
        <PageTitle
          sub={`Balance ${formatCents(g.balanceCents)} of ${formatCents(g.initialCents)}${g.voided ? " · void" : ""}${
            g.expiresOn ? ` · ${g.expired ? "expired" : "expires"} ${giftLongDate(g.expiresOn)}` : " · never expires"
          }`}
        >
          Gift certificate
        </PageTitle>
        <p>
          <Link to="/gift-certificates">All gift certificates</Link>
        </p>
      </div>
      {message && (
        <div className="no-print">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}

      <article className="gift-print stack" aria-label="Printable gift certificate">
        <GiftCard
          design={g.design}
          brandColor={business.branding.brandColor}
          business={business.branding.displayName}
          logoUrl={business.branding.logoUrl}
          headline={g.headline}
          amountCents={g.initialCents}
          goodFor={g.goodFor}
          recipient={g.recipientName}
          from={g.fromName}
          message={g.message}
          code={g.code}
          expiresOn={g.expiresOn}
        />
        <PoweredBy />
      </article>

      {g.expired && !g.voided && (
        <div className="no-print">
          <Alert kind="info">
            This certificate expired on {giftLongDate(g.expiresOn!)}. Its code no longer works, and the {formatCents(g.expiredCents)} left on it counts as kept (income) on that day.
          </Alert>
        </div>
      )}
      {!g.voided && !g.expired && (
        <div className="stack no-print">
          <div className="row">
            <button className="btn" onClick={() => window.print()}>
              Print
            </button>
            <a className="btn btn-secondary" href={`/api/businesses/${business.id}/gift-certificates/${g.id}/pdf`} download>
              Download PDF
            </a>
          </div>
          <form className="card stack" onSubmit={send} noValidate>
            <h2>Email it</h2>
            {g.deliverMethod === "email" && (
              <p className="hint" style={{ margin: 0 }}>
                {g.deliveredAt ? `Emailed ${new Date(g.deliveredAt).toLocaleString()}.` : g.deliverAt ? `Scheduled for ${new Date(g.deliverAt).toLocaleString()}.` : "Not sent yet."}
              </p>
            )}
            <Field label="Recipient's email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <button className="btn btn-secondary" type="submit" disabled={!email}>
              Email now
            </button>
          </form>
          {!voiding ? (
            <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => { setVoiding(true); setVoidText(noMoneyBack ? "0" : (g.balanceCents / 100).toFixed(2)); }}>
              Void this certificate
            </button>
          ) : (
            <form className="card stack" onSubmit={voidIt} noValidate>
              <h2>Void</h2>
              {g.saleRefunded ? (
                <p>The code stops working. Receipt #{g.receiptNumber} was already refunded, so no money goes back again.</p>
              ) : g.boughtOnline ? (
                <p>
                  The code stops working and no money goes back here. To give the buyer their money back, use Refund this order on{" "}
                  <Link to={`/sales/${g.saleId}`}>receipt #{g.receiptNumber}</Link> instead: it sends it back to their card through Stripe and voids this certificate.
                </p>
              ) : (
                <p>The code stops working. Refund some or all of the {formatCents(g.balanceCents)} left, or 0; anything kept counts as earned.</p>
              )}
              {!noMoneyBack && (
              <>
              <fieldset>
                <legend className="legend">Refund how?</legend>
                <div className="method-grid">
                  {MONEY_METHODS.map((m) => (
                    <label key={m} className="choice compact">
                      <input type="radio" name="void-method" checked={voidMethod === m} onChange={() => setVoidMethod(m)} />
                      <span>{PAYMENT_METHOD_LABELS[m]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label="Refund amount in dollars" inputMode="decimal" value={voidText} onChange={(e) => setVoidText(e.target.value)} />
              </>
              )}
              <div className="row">
                <button className="btn" type="submit">
                  Void certificate
                </button>
                <button className="btn btn-secondary" type="button" onClick={() => setVoiding(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {g.voided && g.voidRefundCents > 0 && (
        <section className="card stack no-print" aria-labelledby="void-money-title">
          <h2 id="void-money-title">Money given back</h2>
          <p style={{ margin: 0 }}>
            When it was voided, {formatCents(g.voidRefundCents)} was recorded as given back
            {g.voidMethod ? ` by ${PAYMENT_METHOD_LABELS[g.voidMethod as (typeof MONEY_METHODS)[number]] ?? g.voidMethod}` : ""}.
          </p>
          {isOwner ? (
            <>
              <p className="hint" style={{ margin: 0 }}>
                If that money never left (for example, it was already refunded on the receipt), undo it. The certificate stays void.
              </p>
              <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={undoVoidRefund}>
                Undo the {formatCents(g.voidRefundCents)} given back
              </button>
            </>
          ) : (
            <p className="hint" style={{ margin: 0 }}>If that money never left, an owner or admin can undo it here.</p>
          )}
        </section>
      )}
    </div>
  );
}
