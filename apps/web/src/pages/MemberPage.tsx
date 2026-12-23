import { MemberDoor } from "../components/MemberDoor";
import { MemberClasses } from "../components/MemberClasses";
import { memberClasses } from "../lib/classes";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { Field } from "../components/Field";
import { PortalReturn } from "../components/PortalReturn";
import { PoweredBy } from "../components/SasLogo";
import { SurchargeReview, type SurchargeQuote } from "../components/SurchargeReview";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { addDays, longDate } from "../lib/dates";
import { memberPage, type MemberView, type PayDone } from "../lib/memberships";
import { useStripeCard } from "../lib/use-stripe-card";

type Message = { kind: "success" | "error"; text: string } | null;

/**
 * A member's own page (owner, 2026-12-11), from the QR code at the desk or their email. No sign-in:
 * the private link (after "#") is the key. Status, check-in codes, payments, saving or changing the
 * card for automatic payments (paying what's due), asking to freeze, and cancelling if the owner allows.
 */
export function MemberPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const classes = useMemo(() => memberClasses(token), [token]);
  const [view, setView] = useState<MemberView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"card" | "freeze" | "cancel" | null>(null);
  const [quote, setQuote] = useState<(SurchargeQuote & { tokenId: string }) | null>(null);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const panelRef = useRef<HTMLHeadingElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const card = useStripeCard(panel === "card" ? view?.publishableKey : null, view?.dueCents ?? null, true, view?.methodTypes);
  const choices = (view?.methodTypes?.length ?? 0) > 1;

  const load = useCallback(() => {
    if (!token) return setLoadError("This link is not complete. Open it again from your email or the QR code.");
    memberPage
      .view(token)
      .then((v) => {
        setView(v);
        document.title = `Your membership at ${v.business}`;
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Couldn't open your membership. Please try again."));
  }, [token]);
  useEffect(() => {
    document.title = "Your membership";
    load();
  }, [load]);

  // Coming back from a bank's check that opened another page: finish the payment.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("payment");
    if (!token || !id || !/^[0-9a-f-]{36}$/.test(id)) return;
    memberPage
      .finish(token, id)
      .then((r) => finished(r))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't finish the payment." }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (panel) panelRef.current?.focus();
  }, [panel]);
  useEffect(() => {
    if (message) messageRef.current?.focus();
  }, [message]);

  function finished(r: PayDone) {
    if (r.status === "paid") {
      setPanel(null);
      setQuote(null);
      setMessage({ kind: "success", text: choices ? "Saved. Your membership payments will be made with it automatically." : "Your card is saved. Your membership payments will be made with it automatically." });
      load();
    } else if (r.status === "pending") {
      setPanel(null);
      setQuote(null);
      setMessage({ kind: "success", text: `${r.message} Your next membership payments will be made from this account automatically.` });
      load();
    } else {
      setQuote(null);
      setMessage({ kind: "error", text: r.status === "failed" ? r.message : "It isn't finished yet. Check back in a few minutes." });
    }
  }

  if (loadError) return <main className="booking stack" id="main"><h1>Your membership</h1><Alert kind="error">{loadError}</Alert>{token.startsWith("portal-") && <PortalReturn />}</main>;
  if (!view) return <main className="booking stack" id="main"><p role="status">Loading…</p></main>;
  const v = view;

  async function review(e: FormEvent) {
    e.preventDefault();
    if (!card.ready) return setMessage({ kind: "error", text: choices ? "Enter your payment details." : "Enter your card details." });
    setBusy(true);
    setMessage(null);
    try {
      const tokenId = await card.token();
      if (v.dueCents > 0) setQuote({ tokenId, ...(await memberPage.quote(token, tokenId)) });
      else await save(tokenId, 0);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function save(tokenId: string, total: number) {
    setBusy(true);
    setMessage(null);
    try {
      let r = await memberPage.card(token, tokenId, total);
      if (r.status === "action") {
        await card.confirm(r.clientSecret);
        r = await memberPage.finish(token, r.paymentId);
      }
      finished(r);
    } catch (err) {
      setQuote(null);
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't go through. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function askFreeze(e: FormEvent) {
    e.preventDefault();
    if (!from || !until) return setMessage({ kind: "error", text: "Choose the first and last day of the freeze." });
    setBusy(true);
    setMessage(null);
    try {
      await memberPage.freeze(token, { from, until, reason });
      setPanel(null);
      setMessage({ kind: "success", text: `Sent. ${v.business} will answer by email.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't go through. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await memberPage.cancel(token);
      setPanel(null);
      setMessage({
        kind: "success",
        text: `Cancelled. Your membership ends ${longDate(r.endsOn)}.${r.earlyFeeCents ? ` The ${formatCents(r.earlyFeeCents)} early-cancel fee in your agreement is due.` : ""}`,
      });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't go through. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const bad = v.status === "past_due" || v.status === "stopped";
  const canChange = !v.cancelled && v.status !== "ended";
  const early = !!v.minTermEnd && v.earlyCancelFeeCents > 0 && v.today <= v.minTermEnd;

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={v.palette} />
      <header className="booking-head">
        {v.logoUrl && <img src={v.logoUrl} alt="" className="business-logo" />}
        <h1>Your membership at {v.business}</h1>
      </header>
      <div ref={messageRef} tabIndex={-1}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>

      <section className="card stack" aria-labelledby="mp-status">
        <h2 id="mp-status">
          {v.planName}: <span className={bad ? "error-text" : undefined}>{v.statusLabel}</span>
        </h2>
        <ul className="plain-list">
          <li>{v.planSummary}</li>
          {v.paidThrough && <li>Paid through {longDate(v.paidThrough)}</li>}
          {v.nextBill && v.nextBillCents !== null && (
            <li>
              Next payment {formatCents(v.nextBillCents)} on {longDate(v.nextBill)}
            </li>
          )}
          {v.frozen && <li>Frozen{v.frozenUntil ? ` until ${longDate(v.frozenUntil)}` : ""}. No payments while frozen.</li>}
          {v.freezeFrom && v.freezeTo && <li>Frozen from {longDate(v.freezeFrom)} until {longDate(v.freezeTo)}.</li>}
          {v.freezeRequest && <li>You asked to freeze from {longDate(v.freezeRequest.from)} until {longDate(v.freezeRequest.until)}. {v.business} will answer by email.</li>}
          {v.endsOn && <li>{v.status === "ended" ? "Ended" : "Ends"} {longDate(v.endsOn)}</li>}
        </ul>
      </section>

      <MemberDoor token={token} view={v} />

      <MemberClasses actions={classes} people={v.people} phone={v.phone} />

      <section className="stack" aria-labelledby="mp-cards">
        <h2 id="mp-cards">Check-in {v.people.length === 1 ? "code" : "codes"}</h2>
        <p className="hint">Show this at the front desk to check in. Keep it private, like a key.</p>
        <ul className="member-cards plain-list" aria-label="Check-in codes">
          {v.people.map((p) => (
            <li key={p.code} className="member-card">
              <strong>{v.business}</strong>
              <span>{p.name}</span>
              {/* The server makes the QR code from the member's code alone. */}
              <span role="img" aria-label={`QR code for ${p.name}'s check-in code`} dangerouslySetInnerHTML={{ __html: p.qrSvg }} />
              <code>{p.code}</code>
            </li>
          ))}
        </ul>
      </section>

      <section className="card stack" aria-labelledby="mp-pay">
        <h2 id="mp-pay">Payments</h2>
        {v.dueCents > 0 ? (
          <>
            <ul className="plain-list">
              {v.due.map((d) => (
                <li key={`${d.name}${d.dueDate}`}>
                  {d.name}, due {longDate(d.dueDate)}: {formatCents(d.cents)}
                </li>
              ))}
              {v.dueTaxCents > 0 && <li>Sales tax: {formatCents(v.dueTaxCents)}</li>}
            </ul>
            <p>
              <strong>Due now: {formatCents(v.dueCents)}</strong>
            </p>
          </>
        ) : (
          <p>Nothing is due.</p>
        )}
        <p>{v.autopay && v.card ? `Paid automatically with your ${v.card}.` : "Paid at the front desk."}</p>
        {(v.bankPendingCents ?? 0) > 0 && (
          <Alert kind="info">Bank payment pending: {formatCents(v.bankPendingCents!)} was sent from a bank account and is clearing (3 to 5 business days). It counts as paid once it clears.</Alert>
        )}
        {v.cardPayments && panel !== "card" && !(v.bankPendingCents ?? 0) && (v.dueCents > 0 || canChange) && (
          <div>
            <button type="button" className="btn" onClick={() => setPanel("card")}>
              {choices
                ? v.autopay
                  ? v.dueCents > 0 ? "Change how I pay, and pay" : "Change how I pay"
                  : v.dueCents > 0 ? "Pay and set up automatic payments" : "Set up automatic payments"
                : v.autopay ? (v.dueCents > 0 ? "Update card and pay" : "Update card") : v.dueCents > 0 ? "Pay and save a card" : "Save a card for automatic payments"}
            </button>
          </div>
        )}
        {panel === "card" && (
          <form className="stack" onSubmit={review} noValidate>
            <h3 ref={panelRef} tabIndex={-1}>
              {choices ? "How you'll pay" : v.autopay ? "Your new card" : "Your card"}
            </h3>
            <p className="hint">
              Saved securely with Stripe; your {choices ? "card or account" : "card"} number never reaches {v.business}. Your membership payments are charged to it when they come up
              {v.dueCents > 0 ? `, starting with the ${formatCents(v.dueCents)} due now` : ""}.{v.surchargeNotice ? ` ${v.surchargeNotice}` : ""}
              {v.methodTypes?.includes("us_bank_account") ? " A bank payment takes 3 to 5 business days to clear." : ""}
            </p>
            {card.error && <Alert kind="error">{card.error}</Alert>}
            <div ref={card.ref} />
            {quote ? (
              <SurchargeReview itemLabel="Membership payment" quote={quote} busy={busy} onPay={() => save(quote.tokenId, quote.totalCents)} onBack={() => setQuote(null)} />
            ) : (
              <div className="row">
                <button className="btn" type="submit" disabled={busy}>
                  {busy ? "Checking…" : v.dueCents > 0 ? "Review" : choices ? "Save" : "Save card"}
                </button>
                <button className="btn btn-secondary" type="button" onClick={() => setPanel(null)} disabled={busy}>
                  Not now
                </button>
              </div>
            )}
          </form>
        )}
      </section>

      {canChange && (!v.frozen && !v.freezeFrom && !v.freezeRequest || v.cancelOnline) && (
        <section className="card stack" aria-labelledby="mp-change">
          <h2 id="mp-change">Freeze or cancel</h2>
          <div className="row">
            {!v.frozen && !v.freezeFrom && !v.freezeRequest && (
              <button type="button" className="btn btn-secondary" onClick={() => setPanel("freeze")}>
                Ask to freeze
              </button>
            )}
            {v.cancelOnline && (
              <button type="button" className="btn btn-secondary" onClick={() => setPanel("cancel")}>
                Cancel membership
              </button>
            )}
          </div>
          {panel === "freeze" && (
            <form className="stack" onSubmit={askFreeze} noValidate>
              <h3 ref={panelRef} tabIndex={-1}>
                Ask to freeze
              </h3>
              <p className="hint">No payments and no check-in while frozen. {v.business} approves it and lets you know by email.</p>
              <Field label="First day" type="date" min={v.today} max={addDays(v.today, 366)} value={from} onChange={(e) => setFrom(e.target.value)} />
              <Field label="Last day" type="date" min={from ? addDays(from, 1) : addDays(v.today, 1)} value={until} onChange={(e) => setUntil(e.target.value)} hint="Up to a year." />
              <TextArea label="Anything to add (optional)" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} hint="Like travel or a busy season. No need to share health details." />
              <div className="row">
                <button className="btn" type="submit" disabled={busy}>
                  Send request
                </button>
                <button className="btn btn-secondary" type="button" onClick={() => setPanel(null)}>
                  Never mind
                </button>
              </div>
            </form>
          )}
          {panel === "cancel" && (
            <div className="stack" role="group" aria-labelledby="mp-cancel-h">
              <h3 id="mp-cancel-h" ref={panelRef} tabIndex={-1}>
                Cancel membership
              </h3>
              <p>
                Your membership ends after the time already paid for{v.paidThrough && v.paidThrough >= v.today ? ` (${longDate(v.paidThrough)})` : ""}. No more payments are charged after that.
                {early ? ` Your agreement has a minimum term until ${longDate(v.minTermEnd!)}, so the ${formatCents(v.earlyCancelFeeCents)} early-cancel fee is due.` : ""}
              </p>
              <div className="row">
                <button type="button" className="btn btn-danger" disabled={busy} onClick={cancel}>
                  Cancel my membership
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                  Keep it
                </button>
              </div>
            </div>
          )}
        </section>
      )}
      {v.phone && <p className="hint">Questions? Call {v.business} at {v.phone}.</p>}
      {v.portalPath && (
        <p className="hint">
          <a href={v.portalPath}>Back to your client portal</a>
        </p>
      )}
      <PoweredBy />
    </main>
  );
}
