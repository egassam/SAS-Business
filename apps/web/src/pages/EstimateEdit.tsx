import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { addDays, estimateDeposit, estimateTotals, formatCents, formatQuantity, MAX_ESTIMATE_LINES, parseDollars, parseQuantity, type DepositKind } from "@sas/core";
import { Alert } from "../components/Alert";
import { EstimateTotals } from "../components/EstimateLines";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { WorkAddress } from "../components/WorkAddress";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { todayIn } from "../lib/dates";
import { estimates } from "../lib/estimates";
import { clientPrices } from "../lib/pos";
import { scheduling, type Client, type Service } from "../lib/scheduling";
import { estimateTitle } from "./Estimates";

interface LineDraft { key: number; service: string; description: string; quantity: string; rate: string; taxable: boolean; optional: boolean }
let nextKey = 1;
const blank = (): LineDraft => ({ key: nextKey++, service: "", description: "", quantity: "1", rate: "", taxable: false, optional: false });

/** Make or change an estimate. Saved as a draft; it's numbered when sent. */
export function EstimateEdit() {
  const { business } = useCurrentBusiness();
  const { estimateId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [clients, setClients] = useState<Client[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [ownPrices, setOwnPrices] = useState<Map<string, number>>(new Map());
  const [clientId, setClientId] = useState(params.get("client") ?? "");
  const [expiresOn, setExpiresOn] = useState("");
  const [workAddress, setWorkAddress] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([blank()]);
  const [depositKind, setDepositKind] = useState<DepositKind | "">("");
  const [depositValue, setDepositValue] = useState("");
  const [taxRateBps, setTaxRateBps] = useState(0);
  const [takesCards, setTakesCards] = useState(false);
  const [title, setTitle] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const businessId = business?.id;
  const timezone = business?.timezone;

  useEffect(() => {
    if (!businessId) return;
    let live = true;
    Promise.all([scheduling.clients(businessId), estimates.settings(businessId), estimateId ? estimates.get(businessId, estimateId) : null, scheduling.services(businessId)])
      .then(([c, s, e, sv]) => {
        if (!live) return;
        setClients(c.clients);
        setServices(sv.services);
        setTaxRateBps(s.taxRateBps);
        setTakesCards(s.takesCards);
        if (e) {
          setClientId(e.clientId);
          setExpiresOn(e.expiresOn);
          setWorkAddress(e.workAddress);
          setNote(e.note);
          setTitle(estimateTitle(e));
          setSent(e.state === "sent");
          setDepositKind(e.depositKind ?? "");
          setDepositValue(e.depositKind === "amount" ? (e.depositValue / 100).toFixed(2) : e.depositKind ? String(e.depositValue) : "");
          setLines(e.lines.map((l) => ({ key: nextKey++, service: l.serviceId && sv.services.some((x) => x.id === l.serviceId && x.name === l.description) ? l.serviceId : "other", description: l.description, quantity: formatQuantity(l.quantityHundredths), rate: (l.unitCents / 100).toFixed(2), taxable: l.taxable, optional: l.optional })));
        } else setExpiresOn(addDays(todayIn(timezone), s.validDays));
        setLoaded(true);
      })
      .catch((e) => live && setError(e instanceof ApiError ? e.message : "Could not load the estimate."));
    return () => {
      live = false;
    };
  }, [businessId, estimateId, timezone]);

  useEffect(() => {
    if (!businessId || !clientId) return setOwnPrices(new Map());
    clientPrices.map(businessId, clientId).then(setOwnPrices).catch(() => setOwnPrices(new Map()));
  }, [businessId, clientId]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("finance:write") || !business.permissions.includes("phi:read")) {
    return (
      <div className="stack">
        <PageTitle>Estimate</PageTitle>
        <Alert kind="info">Only the owner can make estimates.</Alert>
      </div>
    );
  }
  const addressesOn = !business.menuOff.includes("job_addresses");
  const isService = (l: LineDraft) => l.service !== "" && l.service !== "other";
  const parsed = lines.map((l) => ({
    description: isService(l) ? (services.find((s) => s.id === l.service)?.name ?? "") : l.description.trim(), serviceId: isService(l) ? l.service : null,
    quantityHundredths: parseQuantity(l.quantity) ?? 0, unitCents: parseDollars(l.rate) ?? 0, taxable: l.taxable, optional: l.optional, chosen: false,
  }));
  const totals = estimateTotals(parsed, taxRateBps);
  const each = estimateTotals(parsed.map((l) => ({ ...l, optional: false })), 0).lineCents;
  const depositNumber = depositKind === "amount" ? (parseDollars(depositValue) ?? 0) : /^\d{1,3}$/.test(depositValue.trim()) ? Number(depositValue) : 0;
  const setLine = (key: number, change: Partial<LineDraft>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...change } : l)));
  const price = (s: Service) => ownPrices.get(`service:${s.id}`) ?? s.priceCents;
  const chooseService = (l: LineDraft, value: string) => {
    const s = services.find((x) => x.id === value);
    setLine(l.key, s ? { service: value, rate: (price(s) / 100).toFixed(2), taxable: s.taxable } : { service: value });
  };

  function problem(): string | null {
    if (!clientId) return "Choose who the estimate is for.";
    if (!expiresOn) return "Choose the last day it's good.";
    for (const [i, l] of lines.entries()) {
      const n = i + 1;
      if (!l.service) return `Line ${n}: choose a service, or "Something else".`;
      if (l.service === "other" && !l.description.trim()) return `Line ${n}: describe the work.`;
      if (!parseQuantity(l.quantity)) return `Line ${n}: enter the quantity or hours, like 1 or 1.5.`;
      if (parseDollars(l.rate) === null) return `Line ${n}: enter the price in dollars, like 75 or 75.00.`;
    }
    if (lines.every((l) => l.optional)) return "Add at least one line that isn't an optional extra.";
    if (depositKind === "percent" && (depositNumber < 1 || depositNumber > 100)) return "Enter the deposit as a percent from 1 to 100.";
    if (depositKind === "amount" && depositNumber < 1) return "Enter the deposit in dollars, like 50.";
    return null;
  }
  const fail = (text: string) => {
    setError(text);
    setTimeout(() => errorRef.current?.focus(), 0);
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const p = problem();
    if (p) return fail(p);
    setBusy(true);
    const body = { clientId, expiresOn, note, workAddress, deposit: depositKind ? { kind: depositKind, value: depositNumber } : null, lines: parsed.map(({ chosen: _, ...l }) => l) };
    try {
      if (estimateId) await estimates.update(business!.id, estimateId, body);
      const id = estimateId ?? (await estimates.create(business!.id, body)).id;
      navigate(`/estimates/${id}?saved=1`);
    } catch (err) {
      fail(err instanceof ApiError ? err.message : "Could not save the estimate.");
    } finally {
      setBusy(false);
    }
  }
  const back = estimateId ? `/estimates/${estimateId}` : "/estimates";

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <p>
        <Link to={back}>
          <span aria-hidden="true">‹ </span>
          {estimateId ? "Back to the estimate" : "Estimates"}
        </Link>
      </p>
      <PageTitle sub={sent ? "The client's link shows your changes right away. Send it again to tell them." : "Saved as a draft. It gets its number when you send it."}>{estimateId ? `Change ${title}` : "New estimate"}</PageTitle>
      {error && (
        <div ref={errorRef} tabIndex={-1}>
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      {!loaded && !error && <p role="status">Loading…</p>}
      {loaded && (
        <form className="stack" onSubmit={save} noValidate>
          <section className="card stack" aria-labelledby="est-who">
            <h2 id="est-who">Who and where</h2>
            <div className="field">
              <label htmlFor="est-client">Client</label>
              <span id="est-client-hint" className="hint">
                Not in your list? <Link to="/clients">Add them under Clients</Link> first.
              </span>
              <select id="est-client" aria-describedby="est-client-hint" value={clientId} disabled={sent} onChange={(e) => setClientId(e.target.value)}>
                <option value="">Choose…</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            {addressesOn && <WorkAddress businessId={business.id} clientId={clientId} value={workAddress} onChange={setWorkAddress} fill={!estimateId} />}
            <Field label="Good through" type="date" hint="After this day the client can't approve it." value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          </section>

          <section className="card stack" aria-labelledby="est-lines">
            <h2 id="est-lines">The work</h2>
            {lines.map((l, i) => {
              const n = i + 1;
              const on = <span className="visually-hidden">, line {n}</span>;
              return (
                <fieldset key={l.key} className="stack invoice-line">
                  <legend className="legend">Line {n}</legend>
                  <div className="field">
                    <label htmlFor={`est-svc-${l.key}`}>Service{on}</label>
                    <select id={`est-svc-${l.key}`} value={l.service} onChange={(e) => chooseService(l, e.target.value)}>
                      <option value="">Choose…</option>
                      {services.map((s) => (
                        <option key={s.id} value={s.id}>{s.name} ({formatCents(price(s))})</option>
                      ))}
                      <option value="other">Something else (type it)</option>
                    </select>
                  </div>
                  {l.service === "other" && <TextArea label={<>What it is{on}</>} hint="For example: Materials, or Haul away the old carpet." rows={2} maxLength={300} value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} />}
                  <div className="row">
                    <Field label={<>Quantity or hours{on}</>} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
                    <Field label={<>Price in dollars{on}</>} inputMode="decimal" value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} />
                  </div>
                  {taxRateBps > 0 && (
                    <label className="choice">
                      <input type="checkbox" checked={l.taxable} onChange={(e) => setLine(l.key, { taxable: e.target.checked })} />
                      <span>Charge sales tax on line {n}</span>
                    </label>
                  )}
                  <label className="choice">
                    <input type="checkbox" checked={l.optional} onChange={(e) => setLine(l.key, { optional: e.target.checked })} />
                    <span>Line {n} is an optional extra the client can add</span>
                  </label>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      Line {n} amount: <strong>{formatCents(each[i] ?? 0)}</strong>
                      {l.optional && " (not in the total)"}
                    </span>
                    {lines.length > 1 && (
                      <button type="button" className="btn btn-secondary" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>
                        Remove line {n}
                      </button>
                    )}
                  </div>
                </fieldset>
              );
            })}
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => setLines([...lines, blank()])} disabled={lines.length >= MAX_ESTIMATE_LINES}>
                Add a line
              </button>
            </div>
            <EstimateTotals {...totals} taxRateBps={taxRateBps} depositCents={estimateDeposit(totals.totalCents, depositKind || null, depositNumber)} />
          </section>

          <section className="card stack" aria-labelledby="est-deposit">
            <h2 id="est-deposit">Deposit</h2>
            <div className="field">
              <label htmlFor="est-deposit-kind">Deposit to start</label>
              <select id="est-deposit-kind" value={depositKind} onChange={(e) => { setDepositKind(e.target.value as DepositKind | ""); setDepositValue(""); }}>
                <option value="">None</option>
                <option value="percent">A percent of the total</option>
                <option value="amount">A dollar amount</option>
              </select>
            </div>
            {depositKind && <Field label={depositKind === "percent" ? "Percent" : "Deposit in dollars"} inputMode="decimal" value={depositValue} onChange={(e) => setDepositValue(e.target.value)} />}
            {depositKind && (
              <p className="hint" style={{ margin: 0 }}>
                {takesCards ? "The client pays it by card right after approving. It comes off their invoice." : "Cards aren't connected (More, Sell gift certificates online), so the client is asked to pay you another way. Record it here when they do; it comes off their invoice."}
              </p>
            )}
          </section>

          <section className="card stack" aria-labelledby="est-note">
            <h2 id="est-note">Message (optional)</h2>
            <TextArea label="Message on the estimate" hint="For example: what's included, or when you could start." rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </section>
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : estimateId ? "Save changes" : "Save draft"}</button>
            <Link className="btn btn-secondary" to={back}>Cancel</Link>
          </div>
        </form>
      )}
    </div>
  );
}
