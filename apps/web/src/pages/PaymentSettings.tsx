import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatCents, parseDollars, parsePercentBps } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { pos, type Product } from "../lib/pos";

/** Sales tax, Venmo and Cash App names, and products for sale. */
export function PaymentSettings() {
  const { business } = useCurrentBusiness();
  const [tax, setTax] = useState("0");
  const [venmo, setVenmo] = useState("");
  const [cashtag, setCashtag] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [pName, setPName] = useState("");
  const [pPrice, setPPrice] = useState("");
  const [pTaxable, setPTaxable] = useState(true);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [loaded, setLoaded] = useState(false);

  const loadProducts = useCallback(() => {
    if (business) pos.products(business.id).then((r) => setProducts(r.products));
  }, [business]);

  // Load saved settings once, before showing the form, so a late reply can never overwrite typing.
  useEffect(() => {
    if (!business) return;
    pos.settings(business.id).then((s) => {
      setTax((s.taxRateBps / 100).toString());
      setVenmo(s.venmoUsername);
      setCashtag(s.cashtag);
      setLoaded(true);
    });
    loadProducts();
  }, [business, loadProducts]);

  if (!business || !loaded) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const taxRateBps = parsePercentBps(tax || "0");
    if (taxRateBps === null) return setMessage({ kind: "error", text: "Enter the tax rate as a percent, like 8.25." });
    try {
      await api(`/api/businesses/${business!.id}/pos/settings`, { method: "PUT", body: { taxRateBps, venmoUsername: venmo, cashtag } });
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

  async function removeProduct(p: Product) {
    await api(`/api/businesses/${business!.id}/products/${p.id}`, { method: "PUT", body: { name: p.name, priceCents: p.priceCents, taxable: p.taxable, active: false } });
    setMessage({ kind: "success", text: `${p.name} was removed.` });
    loadProducts();
  }

  return (
    <div className="stack">
      <PageTitle sub="How you get paid, and what you sell besides services.">Payments and products</PageTitle>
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
        {canManage && (
          <button className="btn" type="submit">
            Save payment settings
          </button>
        )}
      </form>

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
