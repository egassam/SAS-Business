import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { formatCents, parseDollars } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { packages as packagesApi, pos, type PackageType, type Product } from "../lib/pos";
import { scheduling, type Client, type Service } from "../lib/scheduling";
import type { QuickSaleHandoff } from "./Checkout";
import { saleDrafts, useDraftSaver } from "../lib/sale-drafts";
import { SalesInProgress } from "../components/SalesInProgress";

/**
 * One thing that can be sold. This catalog (services, products, packages and
 * gift certificates) is what the online store will show later.
 */
interface CatalogItem {
  key: string;
  group: "Services" | "Products" | "Packages";
  name: string;
  detail: string;
  cents: number;
  line: NonNullable<QuickSaleHandoff["cart"]>[number];
}

const GIFT_AMOUNTS = [5000, 7500, 10000];

/** What a quick sale in progress saves (owner, 2026-12-20). */
interface QuickSaleDraft {
  cart: Record<string, number>;
  clientId: string;
}

/** Quick sale: tap what is being bought, then charge. */
export function QuickSale() {
  return <QuickSalePage key={useLocation().key} />;
}

function QuickSalePage() {
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const draftParam = params.get("draft");
  const [touched, setTouched] = useState(false);
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [announce, setAnnounce] = useState("");
  const [otherGift, setOtherGift] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    const b = business.id;
    const draftP = draftParam
      ? saleDrafts.get<QuickSaleDraft>(b, draftParam).catch((e) => {
          setError(e instanceof ApiError ? e.message : "Could not open that sale in progress.");
          return null;
        })
      : Promise.resolve(null);
    Promise.all([scheduling.services(b), pos.products(b), packagesApi.types(b), scheduling.clients(b).catch(() => ({ clients: [] as Client[] })), draftP])
      .then(([sv, pr, pk, cl, draft]) => {
        const list: CatalogItem[] = [
          ...sv.services.map((s: Service) => ({
            key: `s:${s.id}`, group: "Services" as const, name: s.name, detail: `${s.durationMinutes} minutes`, cents: s.priceCents,
            line: { kind: "service" as const, name: s.name, unitCents: s.priceCents, quantity: 1, taxable: s.taxable, serviceId: s.id },
          })),
          ...pr.products.map((p: Product) => ({
            key: `p:${p.id}`, group: "Products" as const, name: p.name, detail: p.taxable ? "Taxable" : "", cents: p.priceCents,
            line: { kind: "product" as const, name: p.name, unitCents: p.priceCents, quantity: 1, taxable: p.taxable, productId: p.id },
          })),
          ...pk.packageTypes.map((t: PackageType) => ({
            key: `k:${t.id}`, group: "Packages" as const, name: t.name, detail: `${t.sessions} sessions`, cents: t.priceCents,
            line: { kind: "package" as const, name: t.name, unitCents: t.priceCents, quantity: 1, taxable: false, packageTypeId: t.id },
          })),
        ];
        setItems(list);
        setClients(cl.clients);
        if (draft) {
          // Picked up where it was left; anything no longer sold is left out.
          setCart(Object.fromEntries(Object.entries(draft.data.cart ?? {}).filter(([k, n]) => list.some((i) => i.key === k) && n > 0)));
          setClientId(draft.data.clientId ?? "");
        }
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load what you sell."));
  }, [business]);

  const inCartAll = (items ?? []).filter((i) => cart[i.key]);
  // Saved as it's filled in (owner, 2026-12-20), once something is tapped or for a sale picked up.
  const saver = useDraftSaver(
    business?.id,
    "quick_sale",
    { clientId: clientId || null, totalCents: inCartAll.reduce((t, i) => t + i.cents * cart[i.key]!, 0), data: { cart, clientId } satisfies QuickSaleDraft },
    items !== null && (touched || !!draftParam),
    draftParam,
  );

  const shown = useMemo(() => (items ?? []).filter((i) => i.name.toLowerCase().includes(search.trim().toLowerCase())), [items, search]);
  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("sales:write")) return <Alert kind="info">Your role cannot make sales.</Alert>;

  const inCart = (items ?? []).filter((i) => cart[i.key]);
  const count = inCart.reduce((t, i) => t + cart[i.key]!, 0);
  const subtotal = inCart.reduce((t, i) => t + i.cents * cart[i.key]!, 0);
  const needsClient = inCart.some((i) => i.group === "Packages");

  const change = (item: CatalogItem, by: number) => {
    const n = Math.max(0, Math.min(99, (cart[item.key] ?? 0) + by));
    const next = { ...cart, [item.key]: n };
    if (n === 0) delete next[item.key];
    setCart(next);
    setTouched(true);
    const c = Object.values(next).reduce((a, b) => a + b, 0);
    const total = (items ?? []).reduce((t, i) => t + i.cents * (next[i.key] ?? 0), 0);
    setAnnounce(`${by > 0 ? "Added" : "Removed"} ${item.name}. ${c} item${c === 1 ? "" : "s"}, ${formatCents(total)} before tax.`);
  };

  async function charge() {
    setError(null);
    if (needsClient && !clientId) return setError("Choose the client: packages belong to a client.");
    // Checkout carries on with the same sale in progress.
    const draftId = await saver.settle();
    saver.stop();
    const handoff: QuickSaleHandoff = {
      ...(draftId ? { draftId } : {}),
      cart: inCart.map((i) => ({ ...i.line, quantity: i.group === "Packages" ? 1 : cart[i.key]! })).flatMap((l) =>
        l.kind === "package" ? Array.from({ length: cart[`k:${l.packageTypeId}`]! }, () => ({ ...l, quantity: 1 })) : [l],
      ),
      clientId: clientId || undefined,
    };
    navigate("/checkout", { state: handoff });
  }

  async function sellGift(cents: number | null) {
    if (!cents || cents < 100) return setError("Enter a gift certificate amount of at least $1.00.");
    const draftId = touched || draftParam ? await saver.settle() : null;
    saver.stop();
    navigate("/checkout", { state: { ...(draftId ? { draftId } : {}), giftCents: cents, clientId: clientId || undefined, cart: inCart.map((i) => ({ ...i.line, quantity: cart[i.key]! })) } satisfies QuickSaleHandoff });
  }

  const groups = (["Services", "Products", "Packages"] as const).map((g) => [g, shown.filter((i) => i.group === g)] as const).filter(([, list]) => list.length);

  return (
    <div className="quick-sale">
      <div className="stack">
        <PageTitle sub="Tap what is being bought, then charge.">Quick sale</PageTitle>
        {error && <Alert kind="error">{error}</Alert>}
        {!saver.draftId && <SalesInProgress businessId={business.id} />}
        {saver.draftId && (
          <p className="hint" style={{ margin: 0 }}>
            Saved as you go. If you leave, find it under Sales in progress.
          </p>
        )}
        {saver.state === "offline" && (
          <p role="alert" className="error-text" style={{ margin: 0 }}>
            Not saved: no connection. It keeps trying; don't close this page yet.
          </p>
        )}
        {saver.state === "gone" && (
          <p role="alert" className="error-text" style={{ margin: 0 }}>
            This sale was finished or thrown away on another device, so it's no longer saved here.
          </p>
        )}
        <div className="field">
          <label htmlFor="qs-search">Search</label>
          <input id="qs-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {!items && <p role="status">Loading…</p>}
        {items && items.length === 0 && (
          <p className="muted">Nothing to sell yet. Add prices to services, and products or packages, under More, Payments, packages and products.</p>
        )}
        {groups.map(([group, list]) => (
          <section key={group} aria-labelledby={`qs-${group}`} className="stack">
            <h2 id={`qs-${group}`}>{group}</h2>
            <ul className="tile-grid">
              {list.map((i) => (
                <li key={i.key}>
                  <button className={cart[i.key] ? "tile in-cart" : "tile"} onClick={() => change(i, 1)}>
                    <strong>
                      <span className="visually-hidden">Add </span>
                      {i.name}
                    </strong>
                    <span className="tile-price">{formatCents(i.cents)}</span>
                    {i.detail && <span className="hint">{i.detail}</span>}
                    {cart[i.key] ? (
                      <span className="tile-count">
                        ×{cart[i.key]}
                        <span className="visually-hidden"> in sale</span>
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!search && (
          <section aria-labelledby="qs-gift" className="stack">
            <h2 id="qs-gift">Gift certificates</h2>
            <ul className="tile-grid">
              {GIFT_AMOUNTS.map((c) => (
                <li key={c}>
                  <button className="tile" onClick={() => sellGift(c)}>
                    <strong>
                      <span className="visually-hidden">Sell a </span>Gift certificate
                    </strong>
                    <span className="tile-price">{formatCents(c)}</span>
                  </button>
                </li>
              ))}
              <li>
                <div className="tile tile-form">
                  <label htmlFor="qs-gift-other">Other amount</label>
                  <input id="qs-gift-other" inputMode="decimal" value={otherGift} onChange={(e) => setOtherGift(e.target.value)} />
                  <button className="btn btn-secondary" onClick={() => sellGift(parseDollars(otherGift))}>
                    Sell gift certificate
                  </button>
                </div>
              </li>
            </ul>
          </section>
        )}
      </div>

      {count > 0 && (
        <div className="qs-bar">
          <span>
            {count} item{count === 1 ? "" : "s"} · <strong>{formatCents(subtotal)}</strong>
          </span>
          <a className="btn" href="#cart-title" onClick={(e) => { e.preventDefault(); document.getElementById("cart-title")?.scrollIntoView({ block: "start" }); (document.getElementById("qs-client") as HTMLElement | null)?.focus(); }}>
            Review and charge
          </a>
        </div>
      )}

      <aside className="card stack cart" aria-labelledby="cart-title">
        <h2 id="cart-title">This sale</h2>
        <p className="visually-hidden" role="status" aria-live="polite">
          {announce}
        </p>
        {inCart.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <ul className="visit-list">
            {inCart.map((i) => (
              <li key={i.key} className="cart-line">
                <span>
                  {i.name}
                  <span className="hint" style={{ display: "block" }}>
                    {cart[i.key]} × {formatCents(i.cents)}
                  </span>
                </span>
                <span className="row" style={{ gap: "0.4rem", flexWrap: "nowrap" }}>
                  <button className="btn btn-secondary qty" onClick={() => change(i, -1)} aria-label={`One fewer ${i.name}`}>
                    −
                  </button>
                  <button className="btn btn-secondary qty" onClick={() => change(i, 1)} aria-label={`One more ${i.name}`}>
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="field">
          <label htmlFor="qs-client">Client {needsClient ? "(needed for packages)" : "(optional)"}</label>
          <select
            id="qs-client"
            value={clientId}
            onChange={(e) => {
              setClientId(e.target.value);
              setTouched(true);
            }}
          >
            <option value="">No client</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {count} item{count === 1 ? "" : "s"} · {formatCents(subtotal)} before tax and tip
        </p>
        <button className="btn btn-block" onClick={charge} disabled={count === 0}>
          Charge {formatCents(subtotal)}
        </button>
      </aside>
    </div>
  );
}
