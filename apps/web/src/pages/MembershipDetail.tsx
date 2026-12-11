import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, shortDate } from "../lib/dates";
import { CHARGE_NAMES, memberships, type MembershipDetail as Detail } from "../lib/memberships";
import { scheduling, type Client } from "../lib/scheduling";

type Message = { kind: "success" | "error"; text: string } | null;

/** One membership: where it stands, what's due, the people on it, visits, and freezing and cancelling. */
export function MembershipDetail() {
  const { business } = useCurrentBusiness();
  const { accountId = "" } = useParams();
  const [params] = useSearchParams();
  const [m, setM] = useState<Detail | null>(null);
  const [message, setMessage] = useState<Message>(params.get("new") ? { kind: "success", text: "Signed up. Take the first payment, then print or show the member card." } : null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"freeze" | "cancel" | "add" | "link" | "stop" | null>(null);
  const [link, setLink] = useState<{ url: string; qrSvg: string; canEmail: boolean; stripeConnected: boolean } | null>(null);
  const [freezeUntil, setFreezeUntil] = useState("");
  const [cancelWhen, setCancelWhen] = useState<"now" | "period_end">("period_end");
  const [waiveEarly, setWaiveEarly] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [addId, setAddId] = useState("");
  const [waiver, setWaiver] = useState<{ body: string; signedName: string; signedAt: string } | null>(null);
  const panelRef = useRef<HTMLHeadingElement>(null);
  const sells = business?.permissions.includes("sales:write") ?? false;

  const load = useCallback(() => {
    if (!business) return;
    memberships
      .get(business.id, accountId)
      .then(setM)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the membership." }));
  }, [business, accountId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (panel) panelRef.current?.focus();
    if (panel === "add" && business) scheduling.clients(business.id).then((r) => setClients(r.clients)).catch(() => setClients([]));
    if (panel === "link" && business) {
      setLink(null);
      memberships
        .link(business.id, accountId)
        .then(setLink)
        .catch((e) => {
          setPanel(null);
          setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not show the member's link." });
        });
    }
  }, [panel, business]);

  if (!business) return null;
  if (!m) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>;

  async function act(fn: () => Promise<unknown>, done: string) {
    setMessage(null);
    setBusy(true);
    try {
      await fn();
      setMessage({ kind: "success", text: done });
      setPanel(null);
      load();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const due = m.charges.filter((c) => c.status === "due");
  const dueCents = due.reduce((t, c) => t + c.cents, 0);
  const ended = m.status === "ended";
  const early = !!m.minTermEnd && m.earlyCancelFeeCents > 0 && m.today <= m.minTermEnd;
  const statusBad = m.status === "past_due" || m.status === "stopped";

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub={`${m.plan.name} · ${m.plan.summary}`}>{m.name}</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <section className="card stack" aria-labelledby="md-status">
        <h2 id="md-status">
          <span className={statusBad ? "error-text" : undefined}>{m.statusLabel}</span>
        </h2>
        <ul className="plain-list">
          <li>
            {formatCents(m.price.periodCents)} {m.price.period === "month" ? "a month" : "a year"}
            {m.price.taxable ? ", plus sales tax" : ""} · {m.payment === "card" && m.card ? `paid automatically with ${m.card}` : "paid by hand"}
          </li>
          <li>Member since {shortDate(m.startDate)}</li>
          {m.paidThrough && <li>Billed through {shortDate(m.paidThrough)}</li>}
          {m.nextBill && <li>Next due {shortDate(m.nextBill)}</li>}
          {m.minTermEnd && <li>Minimum term until {shortDate(m.minTermEnd)}</li>}
          {m.freezeFrom && m.freezeTo && <li>Freezes from {shortDate(m.freezeFrom)} until {shortDate(m.freezeTo)}</li>}
          {m.source === "online" && <li>Joined online</li>}
          {m.frozenOn && <li>Frozen since {shortDate(m.frozenOn)}{m.frozenUntil ? `, until ${shortDate(m.frozenUntil)}` : ""}</li>}
          {m.endsOn && <li>{ended ? "Ended" : "Cancelled: ends"} {shortDate(m.endsOn)}</li>}
          {statusBad && <li>Access stops when a payment is more than {m.graceDays} day{m.graceDays === 1 ? "" : "s"} late.</li>}
        </ul>
        {sells && (
          <div className="row">
            {due.length > 0 && (
              <Link className="btn" to={`/checkout?clientId=${m.clientId}&charge=all`}>
                Take payment ({formatCents(dueCents)})
              </Link>
            )}
            <Link className="btn btn-secondary" to={`/memberships/${m.id}/cards`}>
              Member cards
            </Link>
          </div>
        )}
      </section>

      <section className="stack" aria-labelledby="md-people">
        <h2 id="md-people">People</h2>
        <ul className="visit-list">
          {m.people.map((p) => (
            <li key={p.id} className="card row" style={{ justifyContent: "space-between" }}>
              <span>
                <Link to={`/clients/${p.clientId}`}>{p.name}</Link>
                {p.payer ? " (pays)" : ""}
                <br />
                <span className="hint">
                  {p.visitsThisMonth} visit{p.visitsThisMonth === 1 ? "" : "s"} this month{m.plan.access === "visits" ? ` of ${m.plan.visitsPerMonth}` : ""}
                </span>
              </span>
              {sells && !p.payer && !ended && (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(() => memberships.removePerson(business.id, m.id, p.id), `${p.name} is off the membership. Their card no longer works.`)}>
                  Remove<span className="visually-hidden"> {p.name}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
        {sells && m.canAddPeople && panel !== "add" && (
          <div>
            <button type="button" className="btn btn-secondary" onClick={() => setPanel("add")}>
              Add a person
            </button>
          </div>
        )}
        {panel === "add" && (
          <div className="card stack">
            <h3 ref={panelRef} tabIndex={-1}>
              Add a person
            </h3>
            {m.plan.family === "addon" && <p className="hint">{formatCents(m.plan.addonCents)} more each billing period, from the next one.</p>}
            <div className="field">
              <label htmlFor="md-add">Client</label>
              <select id="md-add" value={addId} onChange={(e) => setAddId(e.target.value)}>
                <option value="">Choose a client</option>
                {clients
                  .filter((c) => !m.people.some((p) => p.clientId === c.id))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="row">
              <button type="button" className="btn" disabled={busy || !addId} onClick={() => act(() => memberships.addPerson(business.id, m.id, addId), "Added. Print or show their member card.")}>
                Add
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      {sells && m.freezeRequests.length > 0 && (
        <section className="card stack" aria-labelledby="md-asked">
          <h2 id="md-asked">Asked to freeze</h2>
          {m.freezeRequests.map((r) => (
            <div key={r.id} className="stack" style={{ gap: "0.25rem" }}>
              <span>
                From {shortDate(r.from)} until {shortDate(r.until)}
              </span>
              {r.reason && <span className="hint">“{r.reason}”</span>}
              <div className="row">
                <button type="button" className="btn" disabled={busy} onClick={() => act(() => memberships.answerFreeze(business.id, r.id, "approve"), "Approved. The member was emailed the answer if they have an email on file.")}>
                  Approve freeze
                </button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(() => memberships.answerFreeze(business.id, r.id, "decline"), "Declined. The member was emailed the answer if they have an email on file.")}>
                  Decline
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {sells && !ended && (
        <section className="card stack" aria-labelledby="md-auto">
          <h2 id="md-auto">{m.payment === "card" ? "Automatic payments" : "Set up automatic payments"}</h2>
          <p>
            {m.payment === "card" && m.card
              ? `Dues are charged to the member's ${m.card} when they come up. A refused card is tried again after 1, 3 and 7 days, and the member is emailed a link to update it.`
              : "The member saves a card on their own phone, from their membership page. What's due now is paid with it, and later dues are charged automatically. Paying at the desk still works."}
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={() => setPanel("link")}>
              {m.payment === "card" ? "Show the member's page" : "Show QR code and send link"}
            </button>
            {m.payment === "card" && (
              <button type="button" className="btn btn-secondary" onClick={() => setPanel("stop")}>
                Stop automatic payments
              </button>
            )}
          </div>
          {panel === "link" && (
            <div className="stack">
              <h3 ref={panelRef} tabIndex={-1}>
                The member's page
              </h3>
              {!link ? (
                <p role="status">Loading…</p>
              ) : (
                <>
                  {!link.stripeConnected && <Alert kind="info">Connect your Stripe account (More, Sell gift certificates online) so members can save a card. They can still see their membership.</Alert>}
                  <p className="hint">The member scans this with their phone camera. It's their private link, like a key: it shows their check-in codes.</p>
                  <span className="member-card" role="img" aria-label="QR code to the member's page" dangerouslySetInnerHTML={{ __html: link.qrSvg }} />
                  <div className="row">
                    {link.canEmail && (
                      <button type="button" className="btn" disabled={busy} onClick={() => act(() => memberships.emailLink(business.id, m.id), "Emailed the member their link.")}>
                        Email the link
                      </button>
                    )}
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(() => memberships.newLink(business.id, m.id), "Made a new link. The old one no longer works.")}>
                      Make a new link
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                      Done
                    </button>
                  </div>
                  {!link.canEmail && <p className="hint">To email it, add the member's email on their client page and set up email (More, Email and reminders).</p>}
                </>
              )}
            </div>
          )}
          {panel === "stop" && (
            <div className="stack">
              <h3 ref={panelRef} tabIndex={-1}>
                Stop automatic payments?
              </h3>
              <p>The card is no longer charged. Dues are paid at the desk until the member saves a card again.</p>
              <div className="row">
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => act(() => memberships.stopAutopay(business.id, m.id), "Automatic payments stopped.")}>
                  Stop automatic payments
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                  Keep them
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <section className="stack" aria-labelledby="md-charges">
        <h2 id="md-charges">Payments</h2>
        {m.charges.length === 0 ? (
          <p className="muted">Nothing charged yet.</p>
        ) : (
          <ul className="visit-list">
            {m.charges.map((c) => (
              <li key={c.id} className="card row" style={{ justifyContent: "space-between" }}>
                <span>
                  <strong>{CHARGE_NAMES[c.kind]}</strong> · {formatCents(c.cents)}
                  <br />
                  <span className="hint">
                    {c.periodStart && c.periodEnd ? `${shortDate(c.periodStart)} – ${shortDate(c.periodEnd)} · ` : ""}
                    {c.status === "paid" ? `Paid${c.receipt ? ` (receipt #${c.receipt})` : ""}` : c.status === "waived" ? "Waived" : `Due ${shortDate(c.dueDate)}`}
                  </span>
                </span>
                {sells && c.status === "due" && (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(() => memberships.waiveCharge(business.id, c.id), "Waived.")}>
                    Waive<span className="visually-hidden">{` ${CHARGE_NAMES[c.kind].toLowerCase()} due ${shortDate(c.dueDate)}`}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {sells && !m.cancelled && !ended && (
        <section className="card stack" aria-labelledby="md-change">
          <h2 id="md-change">Freeze or cancel</h2>
          <div className="row">
            {m.frozenOn ? (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => act(() => memberships.unfreeze(business.id, m.id), "Unfrozen. Billing starts again after the time already paid for.")}>
                Unfreeze
              </button>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={() => setPanel("freeze")}>
                Freeze
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => setPanel("cancel")}>
              Cancel membership
            </button>
          </div>
          {panel === "freeze" && (
            <div className="stack">
              <h3 ref={panelRef} tabIndex={-1}>
                Freeze
              </h3>
              <p className="hint">No billing and no check-in while frozen. Billing starts again after the time already paid for.</p>
              <Field label="Unfreeze on (optional)" type="date" min={addDays(m.today, 1)} max={addDays(m.today, 366)} value={freezeUntil} onChange={(e) => setFreezeUntil(e.target.value)} hint="Leave empty to unfreeze by hand." />
              <div className="row">
                <button type="button" className="btn" disabled={busy} onClick={() => act(() => memberships.freeze(business.id, m.id, freezeUntil || null), "Frozen.")}>
                  Freeze membership
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                  Keep it active
                </button>
              </div>
            </div>
          )}
          {panel === "cancel" && (
            <div className="stack" role="group" aria-labelledby="md-cancel-h">
              <h3 id="md-cancel-h" ref={panelRef} tabIndex={-1}>
                Cancel membership
              </h3>
              <div className="choice-list">
                <label className="choice">
                  <input type="radio" name="md-when" checked={cancelWhen === "period_end"} onChange={() => setCancelWhen("period_end")} />
                  <span>
                    <strong>At the end of the time paid for</strong>
                    {m.paidThrough && m.paidThrough >= m.today && <span className="hint">They can come in through {shortDate(m.paidThrough)}.</span>}
                  </span>
                </label>
                <label className="choice">
                  <input type="radio" name="md-when" checked={cancelWhen === "now"} onChange={() => setCancelWhen("now")} />
                  <span>
                    <strong>Today</strong>
                    <span className="hint">Access ends today.</span>
                  </span>
                </label>
              </div>
              {early && (
                <label className="choice">
                  <input type="checkbox" checked={waiveEarly} onChange={(e) => setWaiveEarly(e.target.checked)} />
                  <span>
                    <strong>Waive the {formatCents(m.earlyCancelFeeCents)} early-cancel fee</strong>
                    <span className="hint">The minimum term runs until {shortDate(m.minTermEnd!)}.</span>
                  </span>
                </label>
              )}
              <div className="row">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () => memberships.cancel(business.id, m.id, { when: cancelWhen, waiveEarlyFee: waiveEarly }),
                      early && !waiveEarly ? `Cancelled. The ${formatCents(m.earlyCancelFeeCents)} early-cancel fee is due.` : "Cancelled.",
                    )
                  }
                >
                  Cancel membership
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                  Keep it
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <section className="stack" aria-labelledby="md-visits">
        <h2 id="md-visits">Recent check-ins</h2>
        {m.checkins.length === 0 ? (
          <p className="muted">No check-ins yet.</p>
        ) : (
          <ul className="plain-list">
            {m.checkins.map((k) => (
              <li key={k.at}>
                {shortDate(k.date)} · {k.name}
                {k.overridden ? " · let in anyway" : ""}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="stack" aria-labelledby="md-signed">
        <h2 id="md-signed">Agreement</h2>
        <p>
          Signed by {m.signedName} on {new Date(m.signedAt).toLocaleString()}.
        </p>
        {sells &&
          (waiver ? (
            <div className="waiver-text" tabIndex={0} role="region" aria-label="The agreement as signed">
              {waiver.body}
            </div>
          ) : (
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => memberships.waiver(business.id, m.id).then(setWaiver).catch(() => setMessage({ kind: "error", text: "Could not load the agreement." }))}>
                Show what they signed
              </button>
            </div>
          ))}
      </section>
    </div>
  );
}
