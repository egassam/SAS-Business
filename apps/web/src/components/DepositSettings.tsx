import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatCents, parseDollars } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { pos } from "../lib/pos";
import { scheduling, type Service } from "../lib/scheduling";
import { Alert } from "./Alert";

type Kind = "none" | "amount" | "percent";

/** What the deposit comes to for a price (the API works it out the same way). */
export function depositFor(priceCents: number, d: Service["deposit"]): number {
  if (!d) return 0;
  return Math.max(0, Math.min(d.kind === "percent" ? Math.round((priceCents * d.value) / 100) : d.value, priceCents));
}

/**
 * Deposits for online booking, set per service (owner, 2026-12-14): a dollar amount or a percent
 * of the price; blank for none. Paid by card online, so Stripe must be connected.
 */
export function DepositSettings({ businessId, bookable }: { businessId: string; bookable: string[] }) {
  const [services, setServices] = useState<Service[] | null>(null);
  const [stripe, setStripe] = useState<boolean | null>(null);
  useEffect(() => {
    scheduling.services(businessId).then((r) => setServices(r.services)).catch(() => setServices([]));
    pos.settings(businessId).then((s) => setStripe(!!s.stripeConnected)).catch(() => setStripe(false));
  }, [businessId]);
  const shown = (services ?? []).filter((s) => bookable.includes(s.id));
  return (
    <section className="card stack" aria-labelledby="deposits-title">
      <h2 id="deposits-title">Deposits</h2>
      <p className="hint" style={{ margin: 0 }}>
        Ask for a deposit when a client books a service online. They pay it by card, and it comes off the price at checkout. If they cancel before your cancellation
        policy's window it goes back to their card; a late cancellation or no-show keeps it, toward the fee.
      </p>
      {stripe === false && (
        <Alert kind="info">
          Deposits are paid by card, so connect your Stripe account first (<Link to="/online-gifts">More, then Sell gift certificates online</Link>).
        </Alert>
      )}
      {services === null ? (
        <p role="status">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          Choose services clients can book online above first.
        </p>
      ) : (
        shown.map((s) => <DepositRow key={s.id} businessId={businessId} service={s} />)
      )}
    </section>
  );
}

function DepositRow({ businessId, service }: { businessId: string; service: Service }) {
  const [kind, setKind] = useState<Kind>(service.deposit?.kind ?? "none");
  const [text, setText] = useState(service.deposit ? (service.deposit.kind === "amount" ? (service.deposit.value / 100).toFixed(2) : String(service.deposit.value)) : "");
  const [error, setError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const id = `dep-${service.id}`;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    let deposit: Service["deposit"] = null;
    if (kind === "amount") {
      const cents = parseDollars(text);
      if (!cents) return setError("Enter the deposit in dollars, like 20.00.");
      deposit = { kind, value: cents };
    } else if (kind === "percent") {
      const p = Number(text.replace(/[%\s]/g, ""));
      if (!Number.isInteger(p) || p < 1 || p > 100) return setError("Enter a percent from 1 to 100.");
      deposit = { kind, value: p };
    }
    setError(undefined);
    setBusy(true);
    try {
      await api(`/api/businesses/${businessId}/services/${service.id}/deposit`, { method: "PUT", body: { deposit } });
      const cents = depositFor(service.priceCents, deposit);
      setMessage({
        kind: "success",
        text: !deposit ? `No deposit for ${service.name}.` : cents ? `${service.name}: a ${formatCents(cents)} deposit online.` : `Saved. ${service.name} has no price yet, so no deposit is asked for.`,
      });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate aria-label={`Deposit for ${service.name}`} style={{ gap: "0.5rem" }}>
      <div className="row" style={{ alignItems: "end" }}>
        <div className="field">
          <label htmlFor={`${id}-kind`}>
            Deposit for {service.name} ({formatCents(service.priceCents)})
          </label>
          <select
            id={`${id}-kind`}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Kind);
              setError(undefined);
              if (e.target.value === "none") setText("");
            }}
          >
            <option value="none">No deposit</option>
            <option value="amount">A dollar amount</option>
            <option value="percent">A percent of the price</option>
          </select>
        </div>
        {kind !== "none" && (
          <div className="field">
            <label htmlFor={`${id}-value`}>{kind === "amount" ? "Amount in dollars" : "Percent of the price"}</label>
            <input
              id={`${id}-value`}
              inputMode={kind === "amount" ? "decimal" : "numeric"}
              value={text}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(e) => setText(e.target.value)}
            />
            {error && (
              <span id={`${id}-error`} className="error-text">
                {error}
              </span>
            )}
          </div>
        )}
        <div>
          <button className="btn btn-secondary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
    </form>
  );
}
