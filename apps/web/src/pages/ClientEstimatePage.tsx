import { useEffect, useRef, useState, type FormEvent } from "react";
import { estimateDeposit, estimateTotals, formatCents, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { EstimateLines, EstimateTotals } from "../components/EstimateLines";
import { Field } from "../components/Field";
import { PoweredBy } from "../components/SasLogo";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";
import { clientEstimate, type ClientEstimate, type DepositResult } from "../lib/estimates";
import { useStripeCard } from "../lib/use-stripe-card";

const KEEP = "sas-estimate-link";
/** The key after "#" in the emailed link; kept for this tab while a bank's check opens another page. */
function linkToken(): string {
  const hash = window.location.hash.slice(1);
  if (hash) return hash;
  try {
    return sessionStorage.getItem(KEEP) ?? "";
  } catch {
    return "";
  }
}
const said = (err: unknown, otherwise: string) => (err instanceof ApiError || err instanceof Error ? err.message : otherwise);

/** The page a client opens from their estimate email: read it, add extras, type their name to approve or decline, pay the deposit. No sign-in. */
export function ClientEstimatePage() {
  const [token] = useState(linkToken);
  const [e, setE] = useState<ClientEstimate | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [extras, setExtras] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [justNow, setJustNow] = useState<{ emailed: boolean } | null>(null);
  const headRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    return () => window.removeEventListener("hashchange", reload);
  }, []);
  const open = () =>
    clientEstimate
      .open(token)
      .then((r) => {
        setE(r);
        document.title = `Estimate ${r.name}: ${r.business}`;
        return r;
      });
  useEffect(() => {
    document.title = "Your estimate";
    if (!token) return setLoadError("This link is not complete. Please open it again from your email.");
    const back = new URLSearchParams(window.location.search).get("deposit");
    // Back from a bank's check that opened another page: finish the payment first.
    const first = back && /^[0-9a-f-]{36}$/.test(back) ? clientEstimate.finishDeposit(token, back).catch(() => undefined) : Promise.resolve();
    void first.then(open).catch((err) => setLoadError(said(err, "This link no longer works.")));
  }, [token]);

  useEffect(() => {
    if (justNow) headRef.current?.focus();
  }, [justNow]);

  if (!e) return <main className="booking stack" id="main">{loadError ? <Alert kind="error">{loadError}</Alert> : <p role="status">Loading…</p>}</main>;

  const answering = e.status === "sent";
  const lines = e.lines.map((l) => ({ ...l, chosen: answering ? extras.includes(l.id) : l.chosen }));
  const totals = estimateTotals(lines, e.taxRateBps);
  const deposit = answering ? estimateDeposit(totals.totalCents, e.depositKind, e.depositValue) : e.depositCents;
  const optional = lines.filter((l) => l.optional);

  async function answer(how: "approve" | "decline") {
    setError(null);
    setNameError(undefined);
    if (name.trim().length < 2) {
      setNameError("Type your full name.");
      document.getElementById("estimate-name-box")?.querySelector("input")?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await clientEstimate.answer({ token, answer: how, name: name.trim(), version: e!.version, ...(how === "approve" ? { extras, expectedCents: totals.totalCents } : { note: reason }) });
      setE(r);
      setJustNow({ emailed: r.emailed });
    } catch (err) {
      setError(said(err, "That didn't go through. Please try again."));
      // Changed by the business meanwhile: show it as it is now.
      if (err instanceof ApiError && err.status === 409) {
        setExtras([]);
        await open().catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  }
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void answer(declining ? "decline" : "approve");
  };

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={e.palette} />
      <header className="booking-head">
        {e.logoUrl && <img src={e.logoUrl} alt="" className="business-logo" />}
        <h1>Estimate from {e.business}</h1>
      </header>

      {!answering && (
        <section className="card stack" aria-labelledby="answer-title">
          <h2 id="answer-title" ref={headRef} tabIndex={-1}>
            {e.status === "approved" ? (justNow ? "Thank you! It's approved." : "This estimate is approved") : e.status === "declined" ? (justNow ? "Thanks for letting us know" : "This estimate was declined") : e.status === "expired" ? "This estimate has expired" : "This estimate is closed"}
          </h2>
          <p style={{ margin: 0 }}>
            {e.status === "approved"
              ? `${e.decidedName ? `Approved by ${e.decidedName}${e.decidedOn ? ` on ${longDate(e.decidedOn)}` : ""}. ` : ""}${e.business} will be in touch about what's next.${justNow?.emailed ? " A copy is on its way by email." : ""}`
              : e.status === "declined"
                ? `${e.business} knows. If you change your mind, ask them for a new estimate.`
                : e.status === "expired"
                  ? `It was good through ${longDate(e.expiresOn)}. Ask ${e.business} for a new one.`
                  : `${e.business} closed it, so it can't be approved.`}
          </p>
        </section>
      )}
      {error && !answering && <Alert kind="error">{error}</Alert>}
      {e.status === "approved" && e.depositCents > 0 && (
        <Deposit
          e={e}
          token={token}
          onPaid={() => setE({ ...e, depositPaid: true })}
        />
      )}

      <article className="card invoice-doc" aria-label={`Estimate ${e.name}`}>
        <header className="invoice-head">
          <p className="invoice-from">
            <strong>{e.business}</strong>
            {e.from && <><br /><span className="pre-line">{e.from}</span></>}
          </p>
          <div className="invoice-meta">
            <dl className="totals">
              <dt>Number</dt>
              <dd>{e.name}</dd>
              <dt>Date</dt>
              <dd>{shortDate(e.estimateDate)}</dd>
              <dt>Good through</dt>
              <dd>{shortDate(e.expiresOn)}</dd>
            </dl>
          </div>
        </header>
        <div>
          <h2 className="invoice-label">For</h2>
          <p style={{ margin: 0 }}><strong>{e.clientName}</strong></p>
        </div>
        {e.workAddress && (
          <div>
            <h2 className="invoice-label">Where the work is done</h2>
            <p className="pre-line" style={{ margin: 0, overflowWrap: "anywhere" }}>{e.workAddress}</p>
          </div>
        )}
        <EstimateLines caption="The work" lines={lines.filter((l) => !l.optional || (!answering && l.chosen))} />
        {answering && optional.length > 0 && (
          <fieldset className="stack">
            <legend className="legend">Optional extras</legend>
            <p className="hint" style={{ margin: 0 }}>Check any you want. The total changes.</p>
            {optional.map((l) => (
              <label key={l.id} className="choice">
                <input type="checkbox" checked={l.chosen} onChange={(ev) => setExtras(ev.target.checked ? [...extras, l.id] : extras.filter((x) => x !== l.id))} />
                <span>{l.description}: add {formatCents(l.amountCents)}{l.taxable && e.taxRateBps > 0 ? " plus tax" : ""}</span>
              </label>
            ))}
          </fieldset>
        )}
        <EstimateTotals {...totals} taxRateBps={e.taxRateBps} depositCents={deposit} depositPaid={e.depositPaid} />
        {e.note && <p className="pre-line">{e.note}</p>}
      </article>

      {answering && (
        <form className="card stack" onSubmit={submit} noValidate aria-labelledby="your-answer-title">
          <h2 id="your-answer-title">{declining ? "Decline this estimate" : "Your answer"}</h2>
          {error && <Alert kind="error">{error}</Alert>}
          <div id="estimate-name-box">
            <Field label="Your full name" hint={declining ? undefined : `Typing your name and tapping Approve means you agree to this work and the ${formatCents(totals.totalCents)} total.`} autoComplete="name" maxLength={120} value={name} onChange={(ev) => setName(ev.target.value)} error={nameError} />
          </div>
          {declining && <TextArea label="Anything you'd like to say? (optional)" rows={2} maxLength={500} value={reason} onChange={(ev) => setReason(ev.target.value)} />}
          <button className={`btn btn-block${declining ? " btn-danger" : ""}`} type="submit" disabled={busy}>
            {busy ? "Sending…" : declining ? "Yes, decline it" : `Approve ${formatCents(totals.totalCents)}`}
          </button>
          <button className="btn btn-secondary btn-block" type="button" disabled={busy} onClick={() => setDeclining(!declining)}>
            {declining ? "Go back" : "Decline"}
          </button>
          {!declining && deposit > 0 && <p className="hint" style={{ margin: 0 }}>{e.takesCards ? `Next, you can pay the ${formatCents(deposit)} deposit by card.` : `A ${formatCents(deposit)} deposit is due before the work starts. ${e.business} will tell you how to pay it.`}</p>}
        </form>
      )}
      {e.phone && <p className="hint">Questions about this estimate? {ReachBy(e.phoneVia, e.phone)}.</p>}
      <PoweredBy />
    </main>
  );
}

/** The deposit by card, right after approving. The card form is Stripe's; the business never sees the number. */
function Deposit({ e, token, onPaid }: { e: ClientEstimate; token: string; onPaid: () => void }) {
  const on = e.takesCards && !e.depositPaid;
  const card = useStripeCard(on ? e.publishableKey : null, e.depositCents, false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const [paidNow, setPaidNow] = useState(false);
  useEffect(() => {
    if (paidNow) doneRef.current?.focus();
  }, [paidNow]);
  async function pay(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    if (!card.ready) return setError("Enter your card details.");
    setBusy(true);
    try {
      try {
        sessionStorage.setItem(KEEP, token);
      } catch {
        // Only needed when the bank opens another page.
      }
      let r: DepositResult = await clientEstimate.payDeposit({ token, confirmationTokenId: await card.token(), expectedCents: e.depositCents });
      if (r.status === "action") {
        await card.confirm(r.clientSecret);
        r = await clientEstimate.finishDeposit(token, r.depositId);
      }
      if (r.status === "paid") {
        onPaid();
        setPaidNow(true);
      } else setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Reload this page in a few minutes.");
    } catch (err) {
      setError(said(err, "The payment didn't go through. Please try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="deposit-title">
      <h2 id="deposit-title">Deposit</h2>
      {e.depositPaid ? (
        <p ref={doneRef} tabIndex={-1} role="status" style={{ margin: 0 }}>Thank you! Your {formatCents(e.depositCents)} deposit is paid. It comes off your invoice.</p>
      ) : !on ? (
        <p style={{ margin: 0 }}>A {formatCents(e.depositCents)} deposit is due before the work starts. {e.phone ? `${ReachBy(e.phoneVia, e.phone)} to pay it.` : `${e.business} will tell you how to pay it.`}</p>
      ) : (
        <form className="stack" onSubmit={pay} noValidate>
          <p style={{ margin: 0 }}>Pay {formatCents(e.depositCents)} now to get started. It comes off your invoice.</p>
          <p className="hint" style={{ margin: 0 }}>Paid securely through Stripe; your card number never reaches {e.business}.</p>
          <div ref={card.ref} />
          {(error ?? card.error) && <Alert kind="error">{error ?? card.error}</Alert>}
          <button className="btn btn-block" type="submit" disabled={busy}>{busy ? "Paying…" : `Pay the ${formatCents(e.depositCents)} deposit`}</button>
        </form>
      )}
    </section>
  );
}
