import { useCallback, useEffect, useState } from "react";
import { formatCents, parseDollars } from "@sas/core";
import { ApiError } from "../lib/api";
import { clientPrices, type ClientPriceItem } from "../lib/pos";
import { Alert } from "./Alert";
import { Field } from "./Field";

/** The client page's "This client's prices": what they pay when it differs from the usual price. */
export function ClientPrices({ businessId, clientId, clientName }: { businessId: string; clientId: string; clientName: string }) {
  const [items, setItems] = useState<ClientPriceItem[] | null>(null);
  const [canChange, setCanChange] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => {
    clientPrices
      .get(businessId, clientId)
      .then((r) => {
        setItems(r.items);
        setCanChange(r.canChange);
      })
      .catch(() => setItems([]));
  }, [businessId, clientId]);
  useEffect(load, [load]);
  if (!items || items.length === 0) return null;
  const key = (i: ClientPriceItem) => `${i.kind}:${i.itemId}`;
  const special = items.filter((i) => i.priceCents !== null);

  function start() {
    setDraft(Object.fromEntries(items!.map((i) => [key(i), i.priceCents === null ? "" : (i.priceCents / 100).toFixed(2)])));
    setMessage(null);
    setEditing(true);
  }
  async function save() {
    const prices: Array<{ kind: "service" | "package"; itemId: string; priceCents: number }> = [];
    for (const i of items!) {
      const text = (draft[key(i)] ?? "").trim();
      if (!text) continue;
      const cents = parseDollars(text);
      if (cents === null) return setMessage({ kind: "error", text: `Enter the price for ${i.name} in dollars, like 55 or 55.00, or leave it empty for the usual price.` });
      if (cents !== i.standardCents) prices.push({ kind: i.kind, itemId: i.itemId, priceCents: cents });
    }
    try {
      await clientPrices.save(businessId, clientId, prices);
      setEditing(false);
      setMessage({ kind: "success", text: prices.length ? `Saved ${clientName}'s prices. They fill in at checkout and on invoices.` : `${clientName} pays the usual prices.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="client-prices-title">
      <h2 id="client-prices-title">This client's prices</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!editing && (
        <>
          {special.length === 0 ? (
            <p className="muted">{clientName} pays the usual prices.</p>
          ) : (
            <ul className="visit-list">
              {special.map((i) => (
                <li key={key(i)}>
                  <strong>{i.name}</strong>: {formatCents(i.priceCents!)} <span className="hint">(usually {formatCents(i.standardCents)})</span>
                </li>
              ))}
            </ul>
          )}
          {canChange && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={start}>
                Set {clientName}'s prices
              </button>
            </div>
          )}
        </>
      )}
      {editing && (
        <div className="stack">
          <p className="hint">Leave a price empty for the usual price. These fill in at checkout and on invoices, and can still be changed there.</p>
          {items.map((i) => (
            <Field
              key={key(i)}
              label={`${i.name}${i.kind === "package" ? " (package)" : ""}`}
              hint={`Usually ${formatCents(i.standardCents)}`}
              inputMode="decimal"
              value={draft[key(i)] ?? ""}
              onChange={(e) => setDraft({ ...draft, [key(i)]: e.target.value })}
            />
          ))}
          <div className="row">
            <button type="button" className="btn" onClick={save}>
              Save prices
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
