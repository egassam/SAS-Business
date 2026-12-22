import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { CANCEL_POLICY_NOTE_MAX, cancelPolicyLines, formatCents, parseDollars, parsePercentBps } from "@sas/core";
import { Alert } from "../components/Alert";
import { CancelPolicy } from "../components/CancelPolicy";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { packages as packagesApi, pos, type PackageType, type Product } from "../lib/pos";
import { scheduling, type Service } from "../lib/scheduling";

/** Sales tax, Venmo and Cash App names, and products for sale. */
export function PaymentSettings() {
  const { business } = useCurrentBusiness();
  const [tax, setTax] = useState("0");
  const [venmo, setVenmo] = useState("");
  const [cashtag, setCashtag] = useState("");
  const [noShowFee, setNoShowFee] = useState("0");
  const [lateFee, setLateFee] = useState("0");
  const [lateHours, setLateHours] = useState("24");
  const [policyNote, setPolicyNote] = useState("");
  const [lateFull, setLateFull] = useState(false);
  const [noShowFull, setNoShowFull] = useState(false);
  const [ach, setAch] = useState(false);
  const [cashApp, setCashApp] = useState(false);
  const [stripeOn, setStripeOn] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [pName, setPName] = useState("");
  const [pPrice, setPPrice] = useState("");
  const [pTaxable, setPTaxable] = useState(true);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [types, setTypes] = useState<PackageType[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [tName, setTName] = useState("");
  const [tSessions, setTSessions] = useState("10");
  const [tPrice, setTPrice] = useState("");
  const [tServices, setTServices] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const typeFormTitle = useRef<HTMLHeadingElement>(null);
  // Move to the form when editing starts, so it is in view on a phone and announced.
  useEffect(() => {
    if (editing) typeFormTitle.current?.focus();
  }, [editing]);

  const businessId = business?.id;
  const loadProducts = useCallback(() => {
    if (!businessId) return;
    pos.products(businessId).then((r) => setProducts(r.products));
    packagesApi.types(businessId).then((r) => setTypes(r.packageTypes));
    scheduling.services(businessId).then((r) => setServices(r.services));
  }, [businessId]);

  // Load saved settings once per business, before showing the form. A background refresh of the
  // business's details doesn't reload, and a late answer from an earlier load is dropped, so typing is never overwritten.
  useEffect(() => {
    if (!businessId) return;
    let current = true;
    pos.settings(businessId).then((s) => {
      if (!current) return;
      setTax((s.taxRateBps / 100).toString());
      setVenmo(s.venmoUsername);
      setCashtag(s.cashtag);
      setNoShowFee((s.noShowFeeCents / 100).toFixed(2));
      setLateFee((s.lateCancelFeeCents / 100).toFixed(2));
      setLateHours(String(s.lateCancelHours));
      setPolicyNote(s.cancelPolicyNote ?? "");
      setLateFull(s.lateCancelFullPrice === true);
      setNoShowFull(s.noShowFullPrice === true);
      setAch(s.achPayments === true);
      setCashApp(s.cashAppPayments === true);
      setStripeOn(s.stripeConnected === true);
      setLoaded(true);
    });
    loadProducts();
    return () => {
      current = false;
    };
  }, [businessId, loadProducts]);

  if (!business || !loaded) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const taxRateBps = parsePercentBps(tax || "0");
    if (taxRateBps === null) return setMessage({ kind: "error", text: "Enter the tax rate as a percent, like 8.25." });
    const noShowFeeCents = parseDollars(noShowFee || "0");
    const lateCancelFeeCents = parseDollars(lateFee || "0");
    if (noShowFeeCents === null || lateCancelFeeCents === null) return setMessage({ kind: "error", text: "Enter the fees in dollars, like 40 or 25.00 (0 for none)." });
    const lateCancelHours = Number(lateHours);
    if (!Number.isInteger(lateCancelHours) || lateCancelHours < 1 || lateCancelHours > 168) return setMessage({ kind: "error", text: "Enter the late-cancel notice in hours, from 1 to 168." });
    try {
      await api(`/api/businesses/${business!.id}/pos/settings`, {
        method: "PUT",
        body: { taxRateBps, venmoUsername: venmo, cashtag, noShowFeeCents, lateCancelFeeCents, lateCancelHours, lateCancelFullPrice: lateFull, noShowFullPrice: noShowFull, cancelPolicyNote: policyNote, achPayments: ach, cashAppPayments: cashApp },
      });
      setMessage({ kind: "success", text: "Payment settings saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function addProduct(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const priceCents = parseDollars(pPrice);
    if (!pName.trim() || priceCents === null) return setMessage({ kind: "error", text: "Enter the product's name and price." });
    try {
      await api(`/api/businesses/${business!.id}/products`, { body: { name: pName, priceCents, taxable: pTaxable } });
      setMessage({ kind: "success", text: `${pName} was added.` });
      setPName("");
      setPPrice("");
      loadProducts();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  function startEdit(t: PackageType) {
    setMessage(null);
    setEditing(t.id);
    setTName(t.name);
    setTSessions(String(t.sessions));
    setTPrice((t.priceCents / 100).toFixed(2));
    setTServices(t.serviceIds);
  }

  function stopEdit() {
    setEditing(null);
    setTName("");
    setTSessions("10");
    setTPrice("");
    setTServices([]);
  }

  async function addType(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const priceCents = parseDollars(tPrice);
    const sessions = Number(tSessions);
    if (!tName.trim() || priceCents === null || !Number.isInteger(sessions) || sessions < 1) {
      return setMessage({ kind: "error", text: "Enter the package's name, number of sessions and price." });
    }
    try {
      const body = { name: tName, sessions, priceCents, serviceIds: tServices };
      if (editing) {
        await api(`/api/businesses/${business!.id}/package-types/${editing}`, { method: "PUT", body: { ...body, active: true } });
        setMessage({ kind: "success", text: `${tName} was saved. Packages clients already bought keep the terms they paid for.` });
        stopEdit();
        loadProducts();
        return;
      }
      await api(`/api/businesses/${business!.id}/package-types`, { body });
      setMessage({ kind: "success", text: `${tName} was added.` });
      setTName("");
      setTPrice("");
      setTServices([]);
      loadProducts();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  async function removeType(t: PackageType) {
    await api(`/api/businesses/${business!.id}/package-types/${t.id}`, { method: "PUT", body: { name: t.name, sessions: t.sessions, priceCents: t.priceCents, serviceIds: t.serviceIds, active: false } });
    setMessage({ kind: "success", text: `${t.name} is no longer sold. Packages clients already have still work.` });
    loadProducts();
  }

  async function removeProduct(p: Product) {
    await api(`/api/businesses/${business!.id}/products/${p.id}`, { method: "PUT", body: { name: p.name, priceCents: p.priceCents, taxable: p.taxable, active: false } });
    setMessage({ kind: "success", text: `${p.name} was removed.` });
    loadProducts();
  }

  return (
    <div className="stack">
      <PageTitle sub="How you get paid, and what you sell besides services.">Payments, packages and products</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!canManage && <Alert kind="info">Only the owner can change these.</Alert>}

      <form className="card stack" onSubmit={save} noValidate aria-labelledby="pay-title">
        <h2 id="pay-title">Getting paid</h2>
        <fieldset disabled={!canManage} className="stack">
          <legend className="visually-hidden">Getting paid</legend>
          <Field label="Venmo username (optional)" hint="Your @username, for scan-to-pay codes at checkout." value={venmo} onChange={(e) => setVenmo(e.target.value)} autoComplete="off" />
          <Field label="Cash App $cashtag (optional)" hint="For example $HealingHands." value={cashtag} onChange={(e) => setCashtag(e.target.value)} autoComplete="off" />
          <Field label="Sales tax rate in percent" hint="0 if you do not charge sales tax. It applies only to items marked taxable." inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
          <p className="hint">Checkout also takes cash, checks, cards on another device, and other payments.</p>
        </fieldset>
        <fieldset disabled={!canManage} className="stack">
          <legend className="legend">Ways clients can pay online</legend>
          <p className="hint" style={{ margin: 0 }}>
            On invoice pay links, the client portal and memberships, through your Stripe account. Cards are always taken. Turn each of these on in your Stripe account too (Settings, Payment methods), or Stripe won't show it.
          </p>
          {!stripeOn && <p className="hint" style={{ margin: 0 }}>Connect Stripe first (More, Sell gift certificates online).</p>}
          <div className="choice-list">
            <label className="choice">
              <input type="checkbox" checked={ach} onChange={(e) => setAch(e.target.checked)} />
              <span>
                Bank account (ACH)
                <span className="hint">Paid from a checking or savings account. Takes 3 to 5 business days to clear; it counts as paid only then, and if it fails, you and the client get an email. No card surcharge.</span>
              </span>
            </label>
            <label className="choice">
              <input type="checkbox" checked={cashApp} onChange={(e) => setCashApp(e.target.checked)} />
              <span>
                Cash App Pay
                <span className="hint">The client pays in their Cash App. Paid right away. No card surcharge.</span>
              </span>
            </label>
          </div>
        </fieldset>
        <fieldset disabled={!canManage} className="stack">
          <legend className="legend">Cancellation policy and fees</legend>
          <p className="hint" style={{ margin: 0 }}>A set fee of 0 means no fee. When you mark a no-show or a late cancellation, you choose whether to charge it.</p>
          <fieldset className="stack">
            <legend className="legend">A no-show costs</legend>
            <div className="choice-list">
              <label className="choice">
                <input type="radio" name="noshow-kind" checked={!noShowFull} onChange={() => setNoShowFull(false)} />
                <span>A set fee</span>
              </label>
              <label className="choice">
                <input type="radio" name="noshow-kind" checked={noShowFull} onChange={() => setNoShowFull(true)} />
                <span>
                  The full price of the appointment
                  <span className="hint">The client's own price for the service, or its usual price.</span>
                </span>
              </label>
            </div>
          </fieldset>
          {!noShowFull && <Field label="No-show fee ($)" inputMode="decimal" value={noShowFee} onChange={(e) => setNoShowFee(e.target.value)} style={{ maxWidth: "10rem" }} />}
          <fieldset className="stack">
            <legend className="legend">A late cancellation costs</legend>
            <div className="choice-list">
              <label className="choice">
                <input type="radio" name="late-kind" checked={!lateFull} onChange={() => setLateFull(false)} />
                <span>A set fee</span>
              </label>
              <label className="choice">
                <input type="radio" name="late-kind" checked={lateFull} onChange={() => setLateFull(true)} />
                <span>
                  The full price of the appointment
                  <span className="hint">The client's own price for the service, or its usual price. When you cancel a visit, you can choose not to charge it, for example when the time was filled.</span>
                </span>
              </label>
            </div>
          </fieldset>
          {!lateFull && <Field label="Late-cancel fee ($)" inputMode="decimal" value={lateFee} onChange={(e) => setLateFee(e.target.value)} style={{ maxWidth: "10rem" }} />}
          <Field
            label="Cancellations count as late within (hours)"
            hint="For example 24: cancelling less than a day before the visit is late."
            inputMode="numeric"
            value={lateHours}
            onChange={(e) => setLateHours(e.target.value)}
            style={{ maxWidth: "10rem" }}
          />
          <TextArea
            label="Anything else for your cancellation policy (optional)"
            hint="Added after the lines below. For example: Emergencies and illness are always excused."
            value={policyNote}
            maxLength={CANCEL_POLICY_NOTE_MAX}
            rows={3}
            onChange={(e) => setPolicyNote(e.target.value)}
          />
          <div className="card">
            <CancelPolicy
              id="policy-preview"
              heading="h3"
              lines={cancelPolicyLines({
                lateHours: Number(lateHours) >= 1 ? Math.min(168, Math.floor(Number(lateHours))) : 24,
                lateFeeCents: parseDollars(lateFee || "0") ?? 0,
                lateFullPrice: lateFull,
                noShowFeeCents: parseDollars(noShowFee || "0") ?? 0,
                noShowFullPrice: noShowFull,
                note: policyNote,
              })}
            />
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Clients see this policy on your booking page (and agree to it to book), your business page, the cancel-or-change page, your website, and every confirmation and reminder email.
          </p>
        </fieldset>
        {canManage && (
          <button className="btn" type="submit">
            Save payment settings
          </button>
        )}
      </form>

      <section className="card stack" aria-labelledby="packages-title">
        <h2 id="packages-title">Packages</h2>
        <p className="hint">Prepaid sessions, like a 10-pack. Money for a package is owed to the client until they use their sessions.</p>
        {types.length === 0 ? (
          <p className="muted">No packages yet.</p>
        ) : (
          <ul className="visit-list">
            {types.map((t) => (
              <li key={t.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  <strong>{t.name}</strong> · {t.sessions} sessions · {formatCents(t.priceCents)} ({formatCents(Math.floor(t.priceCents / t.sessions))} each)
                  {t.serviceIds.length > 0 && ` · for ${services.filter((s) => t.serviceIds.includes(s.id)).map((s) => s.name).join(", ")}`}
                </span>
                {canManage && (
                  <span className="row">
                    <button className="btn btn-secondary" onClick={() => startEdit(t)} aria-pressed={editing === t.id}>
                      Edit<span className="visually-hidden"> {t.name}</span>
                    </button>
                    <button className="btn btn-secondary" onClick={() => removeType(t)}>
                      Stop selling<span className="visually-hidden"> {t.name}</span>
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && (
          <form className="stack" onSubmit={addType} noValidate aria-labelledby="type-form-title">
            <h3 id="type-form-title" ref={typeFormTitle} tabIndex={-1}>{editing ? `Edit ${types.find((t) => t.id === editing)?.name ?? "package"}` : "Add a package"}</h3>
            {editing && <p className="hint">Changes apply to packages sold from now on. Packages clients already bought keep their sessions and price; correct those on the client's page.</p>}
            <Field label="Package name" hint="For example 10-pack, 60-minute massage." value={tName} onChange={(e) => setTName(e.target.value)} />
            <div className="row">
              <Field label="Number of sessions" inputMode="numeric" value={tSessions} onChange={(e) => setTSessions(e.target.value.replace(/\D/g, ""))} />
              <Field label="Package price in dollars" inputMode="decimal" value={tPrice} onChange={(e) => setTPrice(e.target.value)} />
            </div>
            <fieldset>
              <legend className="legend">Can be used for (leave all unticked for any service)</legend>
              <div className="area-grid">
                {services.map((svc) => (
                  <label key={svc.id} className="choice compact">
                    <input type="checkbox" checked={tServices.includes(svc.id)} onChange={(e) => setTServices(e.target.checked ? [...tServices, svc.id] : tServices.filter((x) => x !== svc.id))} />
                    <span>{svc.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="row">
              <button className="btn" type="submit">
                {editing ? "Save package" : "Add package"}
              </button>
              {editing && (
                <button className="btn btn-secondary" type="button" onClick={stopEdit}>
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}
      </section>

      <section className="card stack" aria-labelledby="products-title">
        <h2 id="products-title">Products and add-ons</h2>
        <p className="hint">
          Service prices are set on the <Link to="/services">Services</Link> page.
        </p>
        {products.length === 0 ? (
          <p className="muted">No products yet.</p>
        ) : (
          <ul className="visit-list">
            {products.map((p) => (
              <li key={p.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  <strong>{p.name}</strong> · {formatCents(p.priceCents)}
                  {p.taxable ? " · taxable" : ""}
                </span>
                {canManage && (
                  <button className="btn btn-secondary" onClick={() => removeProduct(p)}>
                    Remove<span className="visually-hidden"> {p.name}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && (
          <form className="stack" onSubmit={addProduct} noValidate>
            <Field label="Product name" value={pName} onChange={(e) => setPName(e.target.value)} />
            <Field label="Price in dollars" inputMode="decimal" value={pPrice} onChange={(e) => setPPrice(e.target.value)} />
            <label className="choice">
              <input type="checkbox" checked={pTaxable} onChange={(e) => setPTaxable(e.target.checked)} />
              <span>Charge sales tax on this product</span>
            </label>
            <button className="btn" type="submit">
              Add product
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
