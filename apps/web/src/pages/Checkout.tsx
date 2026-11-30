import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  PAYMENT_METHOD_LABELS,
  checkPayments,
  computeTotals,
  formatCents,
  parseDollars,
  validateSale,
  type PaymentMethod,
  type SaleLine,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { packages as packagesApi, pos, type ClientPackage, type PackageType, type PosSettings, type Product } from "../lib/pos";
import { scheduling, type Client, type Service, type Visit } from "../lib/scheduling";

interface Line extends SaleLine {
  key: number;
  priceText: string;
  serviceId?: string | null;
  productId?: string | null;
  packageTypeId?: string | null;
  /** Set when one session of this client package pays for this line. */
  coveredBy?: string | null;
  originalCents?: number;
}

interface PaymentRow {
  key: number;
  method: PaymentMethod;
  amountText: string;
  givenText: string;
  reference: string;
}

const METHODS: PaymentMethod[] = ["cash", "check", "venmo", "cashapp", "card_external", "other"];
let seq = 0;

/** Checkout: what was bought, then how it was paid. Opened from a visit or on its own. */
export function Checkout() {
  const { business } = useCurrentBusiness();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const appointmentId = params.get("appointmentId");
  const visitDate = params.get("date");

  const [settings, setSettings] = useState<PosSettings | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [packageTypes, setPackageTypes] = useState<PackageType[]>([]);
  const [clientPackages, setClientPackages] = useState<ClientPackage[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [clientId, setClientId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [discountText, setDiscountText] = useState("");
  const [tipText, setTipText] = useState("");
  const [payments, setPayments] = useState<PaymentRow[]>([{ key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" }]);
  const [customName, setCustomName] = useState("");
  const [customPrice, setCustomPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!business) return;
    const b = business.id;
    Promise.all([pos.settings(b), scheduling.services(b), pos.products(b), scheduling.clients(b), appointmentId && visitDate ? scheduling.visits(b, visitDate, visitDate) : null])
      .then(([st, sv, pr, cl, vs]) => {
        setSettings(st);
        setServices(sv.services);
        setProducts(pr.products);
        packagesApi.types(b).then((r) => setPackageTypes(r.packageTypes)).catch(() => {});
        setClients(cl.clients);
        const v = vs?.visits.find((x) => x.appointmentId === appointmentId) ?? null;
        setVisit(v);
        if (v) {
          setClientId(v.clientId);
          const svc = sv.services.find((s) => s.id === v.serviceId);
          setLines([
            {
              key: ++seq,
              kind: "service",
              name: svc?.name ?? v.serviceName ?? `${v.durationMinutes}-minute appointment`,
              unitCents: svc?.priceCents ?? 0,
              priceText: ((svc?.priceCents ?? 0) / 100).toFixed(2),
              quantity: 1,
              taxable: svc?.taxable ?? false,
              serviceId: svc?.id ?? null,
            },
          ]);
        }
        setLoaded(true);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load checkout."));
  }, [business, appointmentId, visitDate]);

  useEffect(() => {
    if (!business || !clientId) return setClientPackages([]);
    packagesApi
      .ofClient(business.id, clientId)
      .then((r) => setClientPackages(r.packages.filter((p) => !p.closed && p.sessionsLeft > 0)))
      .catch(() => setClientPackages([]));
  }, [business, clientId]);

  const discountCents = parseDollars(discountText || "0") ?? 0;
  const tipCents = parseDollars(tipText || "0") ?? 0;
  const saleInput = useMemo(
    () => ({ lines: lines.map(({ kind, name, unitCents, quantity, taxable }) => ({ kind, name, unitCents, quantity, taxable })), orderDiscountCents: discountCents, tipCents, taxRateBps: settings?.taxRateBps ?? 0 }),
    [lines, discountCents, tipCents, settings],
  );
  const totals = computeTotals(saleInput);
  // Package sessions pay for the lines they cover; the rest is paid the usual ways.
  const packageTenders = lines
    .filter((l) => l.coveredBy)
    .map((l) => ({ method: "package" as PaymentMethod, amountCents: l.unitCents, clientPackageId: l.coveredBy! }));
  const packagePaid = packageTenders.reduce((t, p) => t + p.amountCents, 0);
  const toPay = totals.totalCents - packagePaid;
  const moneyTenders = payments.map((p) => ({
    method: p.method,
    amountCents: parseDollars(p.amountText || (payments.length === 1 ? (toPay / 100).toFixed(2) : "0")) ?? -1,
    ...(p.method === "cash" && p.givenText ? { tenderedCents: parseDollars(p.givenText) ?? -1 } : {}),
    ...(p.reference ? { reference: p.reference } : {}),
  }));
  const tenders = [...packageTenders, ...(toPay === 0 && payments.length === 1 && !payments[0]!.amountText ? [] : moneyTenders)];
  const paymentCheck = checkPayments(totals.totalCents, tenders);
  const paidSoFar = tenders.reduce((s, t) => s + Math.max(0, t.amountCents), 0);

  /** Uses one session of a client package for the first service it covers. */
  function usePackage(pk: ClientPackage) {
    setError(null);
    const used = lines.filter((l) => l.coveredBy === pk.id).length;
    if (used >= pk.sessionsLeft) return setError(`${pk.name} has no more sessions left.`);
    const line = lines.find((l) => l.kind === "service" && !l.coveredBy && (pk.serviceIds.length === 0 || (l.serviceId && pk.serviceIds.includes(l.serviceId))));
    if (!line) return setError(`Add a service that ${pk.name} covers first.`);
    // Every session after the first in one sale is worth the same, except a package's final session (which the server checks).
    const value = used === 0 ? pk.nextSessionCents : Math.floor(pk.priceCents / pk.sessionsTotal);
    setLines(lines.map((l) => (l.key === line.key ? { ...l, coveredBy: pk.id, originalCents: l.unitCents, unitCents: value, priceText: (value / 100).toFixed(2) } : l)));
  }

  function stopUsingPackage(key: number) {
    setLines(lines.map((l) => (l.key === key ? { ...l, coveredBy: null, unitCents: l.originalCents ?? l.unitCents, priceText: ((l.originalCents ?? l.unitCents) / 100).toFixed(2) } : l)));
  }

  if (!business || (!loaded && !error)) return <p role="status">Loading…</p>;

  const addLine = (l: Omit<Line, "key" | "priceText">) => setLines([...lines, { ...l, key: ++seq, priceText: (l.unitCents / 100).toFixed(2) }]);
  const updateLine = (key: number, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const updatePayment = (key: number, patch: Partial<PaymentRow>) => setPayments(payments.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  const servicesSubtotal = lines.filter((l) => l.kind === "service").reduce((s, l) => s + l.unitCents * l.quantity, 0);

  async function complete(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const problem = validateSale(saleInput) ?? paymentCheck.problem;
    if (problem) return setError(problem);
    setBusy(true);
    try {
      const res = await api<{ id: string; changeCents: number }>(`/api/businesses/${business!.id}/sales`, {
        body: {
          clientId: clientId || null,
          appointmentId: visit ? visit.appointmentId : null,
          visitDate: visit ? visit.date : null,
          lines: lines.map(({ kind, name, unitCents, quantity, taxable, serviceId, productId, packageTypeId }) => ({
            kind, name, unitCents, quantity, taxable, serviceId: serviceId ?? null, productId: productId ?? null, packageTypeId: packageTypeId ?? null,
          })),
          orderDiscountCents: discountCents,
          tipCents,
          payments: tenders,
        },
      });
      navigate(`/sales/${res.id}?new=1`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The sale was not saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub={visit ? `${visit.clientName} · ${shortDate(visit.date)}` : "A sale without an appointment"}>Check out</PageTitle>
      <form className="stack" onSubmit={complete} noValidate>
        {error && <Alert kind="error">{error}</Alert>}

        {!visit && (
          <div className="field">
            <label htmlFor="sale-client">Client (optional)</label>
            <select id="sale-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">No client</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <fieldset className="card stack">
          <legend className="legend">Items</legend>
          {lines.length === 0 && <p className="muted">Add a service or product below.</p>}
          <ul className="visit-list" aria-label="Items in this sale">
            {lines.map((l) => (
              <li key={l.key} className="sale-line">
                <strong>
                  {l.name}
                  {l.kind === "package" && " (prepaid package)"}
                </strong>
                {l.coveredBy && (
                  <p className="hint" style={{ margin: 0 }}>
                    Paid with 1 session of {clientPackages.find((p) => p.id === l.coveredBy)?.name ?? "a package"}.{" "}
                    <button type="button" className="link-button" onClick={() => stopUsingPackage(l.key)}>
                      Don't use the package
                    </button>
                  </p>
                )}
                <div className="row">
                  <Field
                    label={`Price for ${l.name}`}
                    inputMode="decimal"
                    value={l.priceText}
                    readOnly={!!l.coveredBy}
                    onChange={(e) => updateLine(l.key, { priceText: e.target.value, unitCents: parseDollars(e.target.value) ?? l.unitCents })}
                  />
                  <div className="field">
                    <label htmlFor={`qty-${l.key}`}>Quantity</label>
                    <select id={`qty-${l.key}`} value={l.quantity} onChange={(e) => updateLine(l.key, { quantity: Number(e.target.value) })}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button type="button" className="btn btn-secondary" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>
                    Remove<span className="visually-hidden"> {l.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="row">
            {services.length > 0 && (
              <div className="field" style={{ flex: "1 1 12rem" }}>
                <label htmlFor="add-service">Add a service</label>
                <select
                  id="add-service"
                  value=""
                  onChange={(e) => {
                    const s = services.find((x) => x.id === e.target.value);
                    if (s) addLine({ kind: "service", name: s.name, unitCents: s.priceCents, quantity: 1, taxable: s.taxable, serviceId: s.id });
                  }}
                >
                  <option value="">Choose…</option>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({formatCents(s.priceCents)})
                    </option>
                  ))}
                </select>
              </div>
            )}
            {products.length > 0 && (
              <div className="field" style={{ flex: "1 1 12rem" }}>
                <label htmlFor="add-product">Add a product</label>
                <select
                  id="add-product"
                  value=""
                  onChange={(e) => {
                    const p = products.find((x) => x.id === e.target.value);
                    if (p) addLine({ kind: "product", name: p.name, unitCents: p.priceCents, quantity: 1, taxable: p.taxable, productId: p.id });
                  }}
                >
                  <option value="">Choose…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({formatCents(p.priceCents)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {packageTypes.length > 0 && (
            <div className="field">
              <label htmlFor="add-package">Sell a package</label>
              <select
                id="add-package"
                value=""
                onChange={(e) => {
                  const t = packageTypes.find((x) => x.id === e.target.value);
                  if (!t) return;
                  if (!clientId) return setError("Choose the client first: packages belong to a client.");
                  addLine({ kind: "package", name: t.name, unitCents: t.priceCents, quantity: 1, taxable: false, packageTypeId: t.id });
                }}
              >
                <option value="">Choose…</option>
                {packageTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}: {t.sessions} sessions ({formatCents(t.priceCents)})
                  </option>
                ))}
              </select>
            </div>
          )}
          <details>
            <summary>Add something else</summary>
            <div className="row" style={{ marginTop: "0.5rem" }}>
              <Field label="Item name" value={customName} onChange={(e) => setCustomName(e.target.value)} />
              <Field label="Item price" inputMode="decimal" value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const c = parseDollars(customPrice);
                  if (!customName.trim() || c === null) return setError("Enter the item's name and price.");
                  addLine({ kind: "custom", name: customName.trim(), unitCents: c, quantity: 1, taxable: false });
                  setCustomName("");
                  setCustomPrice("");
                }}
              >
                Add item
              </button>
            </div>
          </details>
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">Discount and tip</legend>
          <Field label="Discount in dollars (optional)" inputMode="decimal" value={discountText} onChange={(e) => setDiscountText(e.target.value)} />
          <div className="stack">
            <Field label="Tip in dollars (optional)" inputMode="decimal" value={tipText} onChange={(e) => setTipText(e.target.value)} />
            {servicesSubtotal > 0 && (
              <div className="row" role="group" aria-label="Quick tip">
                {[15, 18, 20, 25].map((pct) => (
                  <button key={pct} type="button" className="btn btn-secondary" onClick={() => setTipText((Math.round((servicesSubtotal * pct) / 100) / 100).toFixed(2))}>
                    {pct}%
                  </button>
                ))}
              </div>
            )}
          </div>
        </fieldset>

        <section className="card" aria-labelledby="totals-title">
          <h2 id="totals-title" className="visually-hidden">
            Totals
          </h2>
          <dl className="totals">
            <dt>Subtotal</dt>
            <dd>{formatCents(totals.subtotalCents)}</dd>
            {totals.discountCents > 0 && (
              <>
                <dt>Discount</dt>
                <dd>−{formatCents(totals.discountCents)}</dd>
              </>
            )}
            {(settings?.taxRateBps ?? 0) > 0 && (
              <>
                <dt>Tax ({((settings?.taxRateBps ?? 0) / 100).toFixed(2)}%)</dt>
                <dd>{formatCents(totals.taxCents)}</dd>
              </>
            )}
            {totals.tipCents > 0 && (
              <>
                <dt>Tip</dt>
                <dd>{formatCents(totals.tipCents)}</dd>
              </>
            )}
            <dt className="total">Total</dt>
            <dd className="total" aria-live="polite">
              {formatCents(totals.totalCents)}
            </dd>
          </dl>
        </section>

        {clientPackages.length > 0 && (
          <section className="card stack" aria-labelledby="use-pkg-title">
            <h2 id="use-pkg-title">Packages this client has</h2>
            <ul className="visit-list">
              {clientPackages.map((pk) => (
                <li key={pk.id} className="row" style={{ justifyContent: "space-between" }}>
                  <span>
                    <strong>{pk.name}</strong>: {pk.sessionsLeft} session{pk.sessionsLeft === 1 ? "" : "s"} left ({formatCents(pk.valueLeftCents)})
                  </span>
                  <button type="button" className="btn btn-secondary" onClick={() => usePackage(pk)}>
                    Use 1 session<span className="visually-hidden"> of {pk.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <fieldset className="card stack">
          <legend className="legend">Payment</legend>
          {packagePaid > 0 && (
            <p role="status" style={{ margin: 0 }}>
              Package sessions pay {formatCents(packagePaid)}. {toPay > 0 ? `${formatCents(toPay)} is left to pay.` : "Nothing else to pay."}
            </p>
          )}
          {(toPay > 0 || payments.length > 1) && payments.map((p, i) => {
            const amount = moneyTenders[i]!.amountCents;
            return (
              <div key={p.key} className="stack payment-row">
                <fieldset>
                  <legend className="legend">{payments.length > 1 ? `Payment ${i + 1}: how is it paid?` : "How is it paid?"}</legend>
                  <div className="method-grid">
                    {METHODS.map((mth) => (
                      <label key={mth} className="choice">
                        <input type="radio" name={`method-${p.key}`} checked={p.method === mth} onChange={() => updatePayment(p.key, { method: mth })} />
                        <span>{PAYMENT_METHOD_LABELS[mth]}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {payments.length > 1 && (
                  <Field label={`Amount for payment ${i + 1}`} inputMode="decimal" value={p.amountText} onChange={(e) => updatePayment(p.key, { amountText: e.target.value })} />
                )}
                {p.method === "cash" && (
                  <>
                    <Field label={payments.length > 1 ? `Cash given for payment ${i + 1} (optional)` : "Cash given (optional)"} hint="To work out change." inputMode="decimal" value={p.givenText} onChange={(e) => updatePayment(p.key, { givenText: e.target.value })} />
                    {p.givenText && parseDollars(p.givenText) !== null && amount > 0 && (parseDollars(p.givenText) ?? 0) >= amount && (
                      <p className="change-due" role="status">
                        Change due: <strong>{formatCents((parseDollars(p.givenText) ?? 0) - amount)}</strong>
                      </p>
                    )}
                  </>
                )}
                {p.method === "check" && <Field label={payments.length > 1 ? `Check number for payment ${i + 1} (optional)` : "Check number (optional)"} value={p.reference} maxLength={60} onChange={(e) => updatePayment(p.key, { reference: e.target.value })} />}
                {(p.method === "venmo" || p.method === "cashapp") && amount > 0 && <PayQr businessId={business.id} method={p.method} cents={amount} />}
                {payments.length > 1 && (
                  <button type="button" className="btn btn-secondary" onClick={() => setPayments(payments.filter((x) => x.key !== p.key))}>
                    Remove payment {i + 1}
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              const first = payments.length === 1 && !payments[0]!.amountText ? [{ ...payments[0]!, amountText: "" }] : payments;
              setPayments([...first, { key: ++seq, method: "cash", amountText: "", givenText: "", reference: "" }]);
            }}
          >
            Split into another payment
          </button>
          {payments.length > 1 && (
            <p role="status" className={paymentCheck.problem ? "error-text" : "muted"}>
              Paid so far {formatCents(paidSoFar)} of {formatCents(totals.totalCents)}.
            </p>
          )}
        </fieldset>

        <button className="btn btn-block" type="submit" disabled={busy || lines.length === 0}>
          {busy ? "Saving…" : `Complete sale · ${formatCents(totals.totalCents)}`}
        </button>
      </form>
    </div>
  );
}

/** Scan-to-pay QR for Venmo or Cash App, with the amount filled in. */
function PayQr({ businessId, method, cents }: { businessId: string; method: "venmo" | "cashapp"; cents: number }) {
  const [qr, setQr] = useState<{ url: string; svg: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setProblem(null);
    pos
      .payQr(businessId, method, cents)
      .then((r) => current && setQr(r))
      .catch((e) => current && setProblem(e instanceof ApiError ? e.message : "Could not make the code."));
    return () => {
      current = false;
    };
  }, [businessId, method, cents]);
  const name = method === "venmo" ? "Venmo" : "Cash App";
  if (problem) return <p className="hint">{problem}</p>;
  if (!qr) return null;
  return (
    <div className="stack">
      <p>
        The client scans this with their phone camera to pay {formatCents(cents)} by {name}. Choose Complete sale once you see the payment arrive.
      </p>
      <div className="qr" role="img" aria-label={`QR code to pay ${formatCents(cents)} by ${name}`} dangerouslySetInnerHTML={{ __html: qr.svg }} />
      <p className="hint">
        Or send them this link: <a href={qr.url} target="_blank" rel="noreferrer">{qr.url}</a>
      </p>
    </div>
  );
}
