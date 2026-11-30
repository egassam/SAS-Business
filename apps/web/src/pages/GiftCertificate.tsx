import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { GIFT_DESIGNS, MONEY_METHODS, PAYMENT_METHOD_LABELS, formatCents, parseDollars } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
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
  const accent = GIFT_DESIGNS.find((d) => d.id === g.design)?.accent ?? "#1d4ed8";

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

  async function voidIt(e: FormEvent) {
    e.preventDefault();
    const cents = parseDollars(voidText || "0");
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
        <PageTitle sub={`Balance ${formatCents(g.balanceCents)} of ${formatCents(g.initialCents)}${g.voided ? " · void" : ""}`}>Gift certificate</PageTitle>
        <p>
          <Link to="/gift-certificates">All gift certificates</Link>
        </p>
      </div>
      {message && (
        <div className="no-print">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}

      <article className="gift-card" style={{ ["--gift" as string]: accent }} aria-label="Printable gift certificate">
        <p className="gift-eyebrow">Gift certificate</p>
        {business.branding.logoUrl && <img src={business.branding.logoUrl} alt="" className="business-logo" />}
        <h2>{business.branding.displayName}</h2>
        <p className="gift-amount">{formatCents(g.initialCents)}</p>
        <p>
          For <strong>{g.recipientName}</strong>
          <br />
          From <strong>{g.fromName}</strong>
        </p>
        {g.message && <p className="gift-message">“{g.message}”</p>}
        <p className="gift-code">{g.code}</p>
        <p className="hint">Show this code when you book or check out. This certificate does not expire.</p>
        <PoweredBy />
      </article>

      {!g.voided && (
        <div className="stack no-print">
          <button className="btn" onClick={() => window.print()} style={{ justifySelf: "start" }}>
            Print or save as PDF
          </button>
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
            <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => { setVoiding(true); setVoidText((g.balanceCents / 100).toFixed(2)); }}>
              Void this certificate
            </button>
          ) : (
            <form className="card stack" onSubmit={voidIt} noValidate>
              <h2>Void</h2>
              <p>The code stops working. Refund some or all of the {formatCents(g.balanceCents)} left, or 0; anything kept counts as earned.</p>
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
    </div>
  );
}
