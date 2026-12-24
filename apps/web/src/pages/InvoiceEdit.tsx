import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { INVOICE_TERMS, addDays, formatCents, formatQuantity, invoiceTotals, parseDollars, parseQuantity } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { WorkAddress } from "../components/WorkAddress";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, todayIn } from "../lib/dates";
import { invoices } from "../lib/invoices";
import { clientPrices } from "../lib/pos";
import { scheduling, type Client, type Service } from "../lib/scheduling";
import { invoiceTitle } from "./Invoices";

interface LineDraft {
  key: number;
  date: string;
  /** A service id, "other" for something typed, or "" before choosing. */
  service: string;
  description: string;
  quantity: string;
  rate: string;
  taxable: boolean;
  note: string;
  /** The visit or fee this line bills (monthly billing), kept as it was. */
  link?: { appointmentId: string | null; visitDate: string | null; visitOutcomeId: string | null };
}

let nextKey = 1;
const blankLine = (date = ""): LineDraft => ({ key: nextKey++, date, service: "", description: "", quantity: "1", rate: "", taxable: false, note: "" });

/** Make or change an invoice. Saved as a draft; it is numbered when sent. */
export function InvoiceEdit() {
  const { business } = useCurrentBusiness();
  const { invoiceId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const today = todayIn(business?.timezone);
  const [clients, setClients] = useState<Client[] | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [ownPrices, setOwnPrices] = useState<Map<string, number>>(new Map());
  const [clientId, setClientId] = useState(params.get("client") ?? "");
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [termsDays, setTermsDays] = useState(15);
  const [billTo, setBillTo] = useState("");
  const [workAddress, setWorkAddress] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([blankLine(today)]);
  const [taxRateBps, setTaxRateBps] = useState(0);
  const [number, setNumber] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const businessId = business?.id;

  useEffect(() => {
    if (!businessId) return;
    // A late answer from an earlier load is dropped, so it can't undo typing.
    let current = true;
    Promise.all([scheduling.clients(businessId), invoices.settings(businessId), invoiceId ? invoices.get(businessId, invoiceId) : null, scheduling.services(businessId)])
      .then(([c, s, inv, sv]) => {
        if (!current) return;
        setClients(c.clients);
        setServices(sv.services);
        setTaxRateBps(s.taxRateBps);
        if (inv) {
          setClientId(inv.clientId);
          setInvoiceDate(inv.invoiceDate);
          setTermsDays(inv.termsDays);
          setBillTo(inv.billTo);
          setWorkAddress(inv.workAddress);
          setNote(inv.note);
          setNumber(inv.number);
          setLines(inv.lines.map((l) => ({ key: nextKey++, date: l.serviceDate ?? "", service: l.serviceId && sv.services.some((x) => x.id === l.serviceId) ? l.serviceId : "other", description: l.description, quantity: formatQuantity(l.quantityHundredths), rate: (l.unitCents / 100).toFixed(2), taxable: l.taxable, note: l.privateNote ?? "", link: { appointmentId: l.appointmentId ?? null, visitDate: l.visitDate ?? null, visitOutcomeId: l.visitOutcomeId ?? null } })));
        } else {
          setTermsDays(s.termsDays);
        }
        setLoaded(true);
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load the invoice."));
    return () => {
      current = false;
    };
  }, [businessId, invoiceId]);

  // The client's own prices, for the service drop-down.
  useEffect(() => {
    if (!businessId || !clientId) return setOwnPrices(new Map());
    clientPrices
      .map(businessId, clientId)
      .then(setOwnPrices)
      .catch(() => setOwnPrices(new Map()));
  }, [businessId, clientId]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("finance:write") || !business.permissions.includes("phi:read")) {
    return (
      <div className="stack">
        <PageTitle>Invoice</PageTitle>
        <Alert kind="info">Only the owner can make invoices.</Alert>
      </div>
    );
  }

  const addressesOn = !business.menuOff.includes("job_addresses");
  const serviceName = (id: string) => services.find((s) => s.id === id)?.name ?? "";
  const isService = (l: LineDraft) => l.service !== "" && l.service !== "other";
  const parsed = lines.map((l) => ({
    serviceDate: l.date || null,
    serviceId: isService(l) ? l.service : null,
    description: isService(l) ? serviceName(l.service) : l.description.trim(), quantityHundredths: parseQuantity(l.quantity) ?? 0, unitCents: parseDollars(l.rate) ?? 0, taxable: l.taxable, privateNote: l.note.trim(), ...(l.link ?? {}) }));
  const totals = invoiceTotals(parsed, taxRateBps);
  /** Choosing a service fills in its price (this client's own price if they have one) and whether it is taxed; both can be changed. */
  const chooseService = (l: LineDraft, value: string) => {
    const s = services.find((x) => x.id === value);
    const price = s ? (ownPrices.get(`service:${s.id}`) ?? s.priceCents) : 0;
    setLine(l.key, s ? { service: value, rate: (price / 100).toFixed(2), taxable: s.taxable } : { service: value });
  };
  const setLine = (key: number, change: Partial<LineDraft>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...change } : l)));

  function problem(): string | null {
    if (!clientId) return "Choose who the invoice is for.";
    if (!invoiceDate) return "Enter the invoice date.";
    for (const [i, l] of lines.entries()) {
      const n = i + 1;
      if (!l.service) return `Line ${n}: choose a service.`;
      if (l.service === "other" && !l.description.trim()) return `Line ${n}: describe what you are charging for.`;
      const q = parseQuantity(l.quantity);
      if (!q) return `Line ${n}: enter the quantity or hours, like 1 or 1.5.`;
      if (parseDollars(l.rate) === null) return `Line ${n}: enter the rate in dollars, like 75 or 75.00.`;
    }
    return null;
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const p = problem();
    if (p) {
      setError(p);
      setTimeout(() => errorRef.current?.focus(), 0);
      return;
    }
    setBusy(true);
    const body = { clientId, invoiceDate, termsDays, billTo, note, lines: parsed, ...(addressesOn ? { workAddress } : {}) };
    try {
      if (invoiceId) {
        await invoices.update(business!.id, invoiceId, body);
        navigate(`/invoices/${invoiceId}?saved=1`);
      } else {
        const r = await invoices.create(business!.id, body);
        navigate(`/invoices/${r.id}?saved=1`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the invoice.");
      setTimeout(() => errorRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <p>
        <Link to={invoiceId ? `/invoices/${invoiceId}` : "/invoices"}>
          <span aria-hidden="true">‹ </span>
          {invoiceId ? "Back to the invoice" : "Invoices"}
        </Link>
      </p>
      <PageTitle sub={number ? "Change it, then send it again." : "Saved as a draft. It gets its number when you send it."}>
        {invoiceId ? `Change ${invoiceTitle({ number })}` : "New invoice"}
      </PageTitle>
      {error && (
        <div ref={errorRef} tabIndex={-1}>
          <Alert kind="error">{error}</Alert>
        </div>
      )}
      {!loaded && !error && <p role="status">Loading…</p>}
      {loaded && (
        <form className="stack" onSubmit={save} noValidate>
          <section className="card stack" aria-labelledby="inv-who">
            <h2 id="inv-who">Bill to</h2>
            <div className="field">
              <label htmlFor="inv-client">Client or organization</label>
              <span id="inv-client-hint" className="hint">
                Organizations are clients too. Not in your list? <Link to="/clients">Add them under Clients</Link> first.
              </span>
              <select id="inv-client" aria-describedby="inv-client-hint" value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">Choose…</option>
                {(clients ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <TextArea label="Address or attention line (optional)" hint="For example: Attn: Accounts Payable, 100 Lake Rd, Springfield." rows={3} value={billTo} onChange={(e) => setBillTo(e.target.value)} />
            {addressesOn && <WorkAddress businessId={business.id} clientId={clientId} value={workAddress} onChange={setWorkAddress} fill={!invoiceId} />}
          </section>

          <section className="card stack" aria-labelledby="inv-when">
            <h2 id="inv-when">Dates</h2>
            <div className="row">
              <Field label="Invoice date" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
              <div className="field">
                <label htmlFor="inv-terms">Payment terms</label>
                <select id="inv-terms" value={termsDays} onChange={(e) => setTermsDays(Number(e.target.value))}>
                  {INVOICE_TERMS.map((t) => (
                    <option key={t.days} value={t.days}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {invoiceDate && <p className="hint">{termsDays === 0 ? "Due when they receive it." : `Due ${longDate(addDays(invoiceDate, termsDays))}.`}</p>}
          </section>

          <section className="card stack" aria-labelledby="inv-lines">
            <h2 id="inv-lines">What you are charging for</h2>
            <p className="hint">
              One line for each day. For hours, 1.5 is an hour and a half. Don't add names of people you saw or anything about their health. A service missing? <Link to="/services">Add it under Services</Link>.
            </p>
            {lines.map((l, i) => {
              const n = i + 1;
              return (
                <fieldset key={l.key} className="stack invoice-line">
                  <legend className="legend">Line {n}</legend>
                  <div className="field">
                    <label htmlFor={`inv-svc-${l.key}`}>
                      Service<span className="visually-hidden">, line {n}</span>
                    </label>
                    <select id={`inv-svc-${l.key}`} value={l.service} onChange={(e) => chooseService(l, e.target.value)}>
                      <option value="">Choose…</option>
                      {services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({formatCents(ownPrices.get(`service:${s.id}`) ?? s.priceCents)}
                          {ownPrices.has(`service:${s.id}`) ? ", their price" : ""})
                        </option>
                      ))}
                      <option value="other">Something else (type it)</option>
                    </select>
                  </div>
                  {l.service === "other" && (
                    <Field label={<>What it was<span className="visually-hidden">, line {n}</span></>} hint="For example: Travel, or Supplies." value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} autoComplete="off" />
                  )}
                  <div className="row">
                    <Field label={<>Date<span className="visually-hidden">, line {n}</span></>} type="date" value={l.date} onChange={(e) => setLine(l.key, { date: e.target.value })} />
                    <Field label={<>Quantity or hours<span className="visually-hidden">, line {n}</span></>} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
                  </div>
                  <Field label={<>Rate in dollars<span className="visually-hidden">, line {n}</span></>} hint={isService(l) ? "Filled in from the service. You can change it." : undefined} inputMode="decimal" value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} />
                  <TextArea
                    label={<>Private notes<span className="visually-hidden">, line {n}</span></>}
                    hint="Only you see this. It's never on the invoice. For example: which therapist did it, to pay them."
                    rows={2}
                    maxLength={1000}
                    value={l.note}
                    onChange={(e) => setLine(l.key, { note: e.target.value })}
                  />
                  {taxRateBps > 0 && (
                    <label className="choice">
                      <input type="checkbox" checked={l.taxable} onChange={(e) => setLine(l.key, { taxable: e.target.checked })} />
                      <span>Charge sales tax on line {n}</span>
                    </label>
                  )}
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      Line {n} amount: <strong>{formatCents(totals.lineCents[i] ?? 0)}</strong>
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
              <button type="button" className="btn btn-secondary" onClick={() => setLines([...lines, blankLine(lines.at(-1)?.date ?? invoiceDate)])} disabled={lines.length >= 100}>
                Add a line
              </button>
            </div>
            <dl className="totals" aria-live="polite">
              {totals.taxCents > 0 && (
                <>
                  <dt>Subtotal</dt>
                  <dd>{formatCents(totals.subtotalCents)}</dd>
                  <dt>Sales tax ({(taxRateBps / 100).toFixed(2)}%)</dt>
                  <dd>{formatCents(totals.taxCents)}</dd>
                </>
              )}
              <dt className="total">Total</dt>
              <dd className="total">{formatCents(totals.totalCents)}</dd>
            </dl>
          </section>

          <section className="card stack" aria-labelledby="inv-note">
            <h2 id="inv-note">Message (optional)</h2>
            <TextArea label="Message on the invoice" hint="For example: Thank you! PO number 4471." rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </section>

          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? "Saving…" : invoiceId ? "Save changes" : "Save draft"}
            </button>
            <Link className="btn btn-secondary" to={invoiceId ? `/invoices/${invoiceId}` : "/invoices"}>
              Cancel
            </Link>
          </div>
        </form>
      )}
    </div>
  );
}
