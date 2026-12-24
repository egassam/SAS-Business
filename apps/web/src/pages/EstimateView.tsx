import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { CREDIT_MONEY_METHODS, CREDIT_MONEY_METHOD_LABELS, estimateTotals, formatCents, formatInvoiceNumber, formatMinute, ReachBy, type CreditMoneyMethod } from "@sas/core";
import { Alert } from "../components/Alert";
import { EstimateLines, EstimateTotals } from "../components/EstimateLines";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, shortDate } from "../lib/dates";
import { estimates, type Estimate } from "../lib/estimates";
import { EstimateBadge, estimateTitle } from "./Estimates";

type Panel = null | "send" | "approve" | "close" | "delete" | "deposit" | "refund";

export function EstimateView() {
  const { estimateId } = useParams();
  return <EstimatePage key={estimateId} id={estimateId!} />;
}

/** One estimate: sending it, the client's answer, the deposit, then booking the job or making the invoice. */
function EstimatePage({ id }: { id: string }) {
  const { business } = useCurrentBusiness();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [e, setE] = useState<Estimate | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(params.get("saved") ? { kind: "success", text: "Saved." } : params.get("copied") ? { kind: "success", text: "Copied as a new draft. Change what's different, then send it." } : null);
  const [panel, setPanel] = useState<Panel>(null);
  const [to, setTo] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [extras, setExtras] = useState<string[]>([]);
  const [method, setMethod] = useState<CreditMoneyMethod>("cash");
  const [busy, setBusy] = useState(false);
  const messageRef = useRef<HTMLDivElement>(null);
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId) return;
    estimates
      .get(businessId, id)
      .then((v) => {
        setE(v);
        setTo((t) => t || v.emailTo || v.clientEmail);
      })
      .catch((err) => setMessage({ kind: "error", text: err instanceof ApiError && err.status !== 404 ? err.message : "This estimate was not found." }));
  }, [businessId, id]);
  useEffect(load, [load]);

  if (!business || !e) {
    return (
      <div className="stack">
        <PageTitle>Estimate</PageTitle>
        {message?.kind === "error" ? <Alert kind="error">{message.text}</Alert> : <p role="status">Loading…</p>}
        <p><Link to="/estimates">All estimates</Link></p>
      </div>
    );
  }
  const canWrite = business.permissions.includes("finance:write");
  const title = estimateTitle(e);
  const show = (kind: "success" | "error", text: string) => {
    setMessage({ kind, text });
    setTimeout(() => messageRef.current?.focus(), 0);
  };
  /** Does it, says how it went, and shows the estimate as it is now. */
  async function run(work: () => Promise<string | void>) {
    setBusy(true);
    try {
      const text = await work();
      setPanel(null);
      if (text) show("success", text);
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "That didn't go through. Try again.");
    } finally {
      setBusy(false);
      load();
    }
  }
  const sendEmail = (ev: FormEvent) => {
    ev.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(to.trim())) return show("error", "Enter the email address to send it to, like name@example.com.");
    void run(async () => {
      await estimates.send(business.id, e.id, { how: "email", to: to.trim() });
      return `The estimate was emailed to ${to.trim()}.`;
    });
  };
  const getLink = () =>
    run(async () => {
      setLink((await estimates.send(business.id, e.id, { how: "link" })).url);
      return "Here's the client's private link. Copy it into a text or email.";
    });
  const copyLink = async () => {
    await navigator.clipboard?.writeText(link!).catch(() => undefined);
    show("success", "Link copied.");
  };
  const makeInvoice = () => run(async () => navigate(`/invoices/${(await estimates.invoice(business.id, e.id)).id}`));
  const copy = () => run(async () => navigate(`/estimates/${(await estimates.copy(business.id, e.id)).id}?copied=1`));

  const waiting = e.status === "sent" || e.status === "expired" || e.status === "draft";
  const optional = e.lines.filter((l) => l.optional);
  const service = e.lines.find((l) => l.serviceId && (!l.optional || l.chosen))?.serviceId;
  const depositPaid = e.deposit?.status === "paid";
  const approvedTotal = estimateTotals(e.lines.map((l) => ({ ...l, chosen: extras.includes(l.id) })), e.taxRateBps).totalCents;
  const toggle = (p: Panel) => setPanel(panel === p ? null : p);
  const confirm = (text: string, yes: string, act: () => void) => (
    <div className="card row">
      <span>{text}</span>
      <button className="btn btn-danger" onClick={act} disabled={busy}>{yes}</button>
      <button className="btn btn-secondary" onClick={() => setPanel(null)}>Keep it</button>
    </div>
  );

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <div className="no-print stack">
        <p>
          <Link to="/estimates"><span aria-hidden="true">‹ </span>Estimates</Link>
        </p>
        <PageTitle sub={`${e.clientName} · ${formatCents(e.totalCents)}`}>{title}</PageTitle>
        <p className="row">
          <EstimateBadge status={e.status} />
          {e.sentOn && <span className="hint">{e.sentByEmail ? `Emailed ${shortDate(e.sentOn)}` : `Ready to share since ${shortDate(e.sentOn)}`}{e.remindedOn ? `, reminded ${shortDate(e.remindedOn)}` : ""}</span>}
        </p>
        <div ref={messageRef} tabIndex={-1}>{message && <Alert kind={message.kind}>{message.text}</Alert>}</div>

        {e.decidedOn && (e.state === "approved" || e.state === "declined") && (
          <p style={{ margin: 0 }}>
            {e.state === "approved" ? "Approved" : "Declined"} {longDate(e.decidedOn)} {e.decidedByBusiness ? "(marked by your business)" : `by ${e.decidedName}`}.
            {e.declineNote && <> They said: “{e.declineNote}”</>}
          </p>
        )}
        {e.status === "expired" && <Alert kind="info">This estimate ended {longDate(e.expiresOn)}, so the client can't approve it. Tap Change to give it a later day, then send it again.</Alert>}

        {canWrite && e.state === "approved" && (
          <section className="card stack" aria-labelledby="next-title">
            <h2 id="next-title">What's next</h2>
            {e.visit ? (
              <Link className="btn btn-secondary btn-block" to={`/schedule?date=${e.visit.date}&view=day`}>
                Job booked: {shortDate(e.visit.date)} at {formatMinute(e.visit.startMinute)}
              </Link>
            ) : (
              <Link className="btn btn-block" to={`/schedule/new?client=${e.clientId}${service ? `&service=${service}` : ""}&estimate=${e.id}`}>
                Book the job
              </Link>
            )}
            {e.invoice ? (
              <Link className="btn btn-secondary btn-block" to={`/invoices/${e.invoice.id}`}>
                Open {e.invoice.number ? formatInvoiceNumber(e.invoice.number) : "the draft invoice"}
              </Link>
            ) : (
              <button className="btn btn-block" onClick={makeInvoice} disabled={busy}>Make the invoice</button>
            )}
          </section>
        )}

        {e.state === "approved" && e.depositCents > 0 && (
          <section className="card stack" aria-labelledby="deposit-title">
            <h2 id="deposit-title">Deposit</h2>
            <p style={{ margin: 0 }}>
              {depositPaid
                ? `${formatCents(e.deposit!.amountCents)} paid${e.deposit!.byCard ? " by card" : ""}. ${e.deposit!.onInvoice ? "It came off the invoice." : "It's on their account credit and comes off the invoice when you send it."}`
                : e.deposit?.status === "paying"
                  ? "The client is paying it by card right now."
                  : `${e.deposit?.status === "refunded" ? `${formatCents(e.deposit.refundedCents ?? 0)} was given back. ` : ""}${formatCents(e.depositCents)} isn't paid yet.${e.business.takesCards ? " The client can pay by card from their link." : ""}`}
            </p>
            {canWrite && !depositPaid && e.deposit?.status !== "paying" && (
              <div><button className="btn btn-secondary" aria-expanded={panel === "deposit"} onClick={() => toggle("deposit")}>They paid another way</button></div>
            )}
            {canWrite && depositPaid && !e.deposit!.onInvoice && (
              <div><button className="btn btn-secondary" aria-expanded={panel === "refund"} onClick={() => toggle("refund")}>Give the deposit back</button></div>
            )}
            {panel === "deposit" && (
              <div className="stack">
                <div className="field">
                  <label htmlFor="dep-method">Paid by</label>
                  <select id="dep-method" value={method} onChange={(ev) => setMethod(ev.target.value as CreditMoneyMethod)}>
                    {CREDIT_MONEY_METHODS.map((m) => (
                      <option key={m} value={m}>{CREDIT_MONEY_METHOD_LABELS[m]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <button className="btn" disabled={busy} onClick={() => run(async () => { await estimates.recordDeposit(business.id, e.id, method); return `The ${formatCents(e.depositCents)} deposit is recorded.`; })}>
                    Record {formatCents(e.depositCents)}
                  </button>
                </div>
              </div>
            )}
            {panel === "refund" &&
              confirm(e.deposit!.byCard ? "Send the deposit back to the client's card? This can't be undone." : "Record that you gave the deposit back?", "Yes, give it back", () =>
                run(async () => {
                  const r = await estimates.refundDeposit(business.id, e.id);
                  return r.refundedCents ? `${formatCents(r.refundedCents)} ${e.deposit!.byCard ? "is going back to their card (5 to 10 days)" : "is recorded as given back"}.` : "The deposit was already used from their account credit, so there was nothing to give back.";
                }),
              )}
          </section>
        )}

        <div className="row">
          {canWrite && waiting && (
            <>
              {e.status !== "expired" && <button className="btn" aria-expanded={panel === "send"} onClick={() => toggle("send")}>{e.state === "draft" ? "Send" : "Send again"}</button>}
              <button className="btn btn-secondary" aria-expanded={panel === "approve"} onClick={() => toggle("approve")}>They said yes</button>
              <Link className="btn btn-secondary" to={`/estimates/${e.id}/edit`}>Change</Link>
            </>
          )}
          <a className="btn btn-secondary" href={`/api/businesses/${business.id}/estimates/${e.id}/pdf`} download>Download PDF</a>
          {canWrite && <button className="btn btn-secondary" onClick={copy} disabled={busy}>Copy as a new estimate</button>}
          {canWrite && e.state === "draft" && <button className="btn btn-secondary" aria-expanded={panel === "delete"} onClick={() => toggle("delete")}>Delete draft</button>}
          {canWrite && e.state !== "draft" && e.state !== "cancelled" && !e.invoice && !e.visit && <button className="btn btn-secondary" aria-expanded={panel === "close"} onClick={() => toggle("close")}>Close it</button>}
        </div>

        {panel === "send" && (
          <section className="card stack" aria-labelledby="send-title">
            <h2 id="send-title">Send the estimate</h2>
            {e.business.emailReady ? (
              <form className="stack" onSubmit={sendEmail} noValidate>
                <Field label="Email it to" type="email" autoComplete="off" hint="They get a private link to read, approve or decline it, and a PDF." value={to} onChange={(ev) => setTo(ev.target.value)} />
                <div><button className="btn" type="submit" disabled={busy}>{busy ? "Sending…" : "Send by email"}</button></div>
              </form>
            ) : (
              <p>To email estimates, set up your email first: <Link to="/email">Email and reminders</Link>.</p>
            )}
            <div><button className="btn btn-secondary" onClick={getLink} disabled={busy}>Get a link to text them</button></div>
          </section>
        )}
        {link && (
          <section className="card stack" aria-label="The client's link">
            <Field label="The client's private link" value={link} readOnly onFocus={(ev) => ev.currentTarget.select()} />
            <div><button className="btn btn-secondary" onClick={copyLink}>Copy the link</button></div>
          </section>
        )}
        {panel === "approve" && (
          <section className="card stack" aria-labelledby="yes-title">
            <h2 id="yes-title">They said yes</h2>
            <p className="hint" style={{ margin: 0 }}>Use this when they told you in person or on the phone.</p>
            {optional.length > 0 && (
              <fieldset className="stack">
                <legend className="legend">Extras they want</legend>
                {optional.map((l) => (
                  <label key={l.id} className="choice">
                    <input type="checkbox" checked={extras.includes(l.id)} onChange={(ev) => setExtras(ev.target.checked ? [...extras, l.id] : extras.filter((x) => x !== l.id))} />
                    <span>{l.description} ({formatCents(l.amountCents)})</span>
                  </label>
                ))}
              </fieldset>
            )}
            <div><button className="btn" disabled={busy} onClick={() => run(async () => { await estimates.approve(business.id, e.id, extras); return "Marked approved. Book the job or make the invoice."; })}>Mark approved for {formatCents(approvedTotal)}</button></div>
          </section>
        )}
        {panel === "close" && confirm("Close this estimate? The client's link will say it's closed. It stays in your list.", "Yes, close it", () => run(async () => { await estimates.close(business.id, e.id); return "Closed."; }))}
        {panel === "delete" && confirm("Delete this draft? This can't be undone.", "Yes, delete it", () => run(async () => { await estimates.remove(business.id, e.id); navigate("/estimates"); }))}
      </div>

      <article className="card invoice-doc" aria-label={title}>
        <header className="invoice-head">
          <div>
            {e.business.logoUrl && <img src={e.business.logoUrl} alt="" className="business-logo" />}
            <p className="invoice-from">
              <strong>{e.business.name}</strong>
              {e.business.from && <><br /><span className="pre-line">{e.business.from}</span></>}
            </p>
          </div>
          <div className="invoice-meta">
            <p className="invoice-word">Estimate</p>
            <dl className="totals">
              <dt>Number</dt>
              <dd>{e.number ? title : "Draft"}</dd>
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
        <EstimateLines caption="The work" lines={e.lines.filter((l) => !l.optional || l.chosen)} />
        <EstimateTotals {...e} depositPaid={depositPaid} />
        {optional.some((l) => !l.chosen) && (
          <div>
            <h2 className="invoice-label">{e.state === "approved" ? "Extras they didn't choose" : "Optional extras (not in the total)"}</h2>
            <EstimateLines caption="Optional extras" lines={optional.filter((l) => !l.chosen)} />
          </div>
        )}
        {e.note && <p className="pre-line">{e.note}</p>}
        {(e.business.footer || e.business.phone) && (
          <p className="muted" style={{ textAlign: "center", margin: 0 }}>
            {[e.business.footer, e.business.phone && `Questions? ${ReachBy(e.business.phoneVia, e.business.phone)}.`].filter(Boolean).join(" · ")}
          </p>
        )}
      </article>
    </div>
  );
}
