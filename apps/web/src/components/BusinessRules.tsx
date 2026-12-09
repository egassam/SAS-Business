import { useEffect, useState } from "react";
import { GIFT_EXPIRE_CHOICES, US_STATES, giftLaw, stateName, type AccountingBasis } from "@sas/core";
import { Alert } from "./Alert";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { gifts, type GiftExpiry } from "../lib/pos";

/** The suggested gift certificate rule for a state, in one sentence. */
export function giftRuleText(state: string | null | undefined): string {
  const law = giftLaw(state);
  if (!state) return "Choose your state to see its suggested gift certificate rule.";
  return law.years
    ? `Suggested for ${stateName(state)}: gift certificates expire ${law.years} years after purchase. ${law.law}.`
    : `Suggested for ${stateName(state)}: gift certificates never expire. ${law.law}.`;
}

const yearsText = (years: number | null) => (years ? `Expire ${years} years after purchase` : "Never expire");

/**
 * The owner chooses how long gift certificates last (owners and admins). The state's rule is only the suggestion:
 * the choice, and responsibility for it, is the business's.
 */
export function GiftExpirySetting() {
  const { business } = useCurrentBusiness();
  const [e, setE] = useState<GiftExpiry | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    if (business) gifts.expiry(business.id).then(setE).catch(() => setMessage({ kind: "error", text: "Could not load the expiration setting." }));
  }, [business]);
  if (!business || !e) return null;
  const canManage = business.permissions.includes("business:manage");

  async function choose(value: string) {
    setMessage(null);
    const choice = value === "state" ? null : Number(value);
    try {
      const next = await gifts.setExpiry(business!.id, choice);
      setE(next);
      setMessage({ kind: "success", text: `Saved. Gift certificates sold from now on: ${yearsText(next.expireYears).toLowerCase()}. Ones already sold keep what is printed on them.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="gift-expiry-title">
      <h2 id="gift-expiry-title" style={{ margin: 0 }}>
        Expiration
      </h2>
      <div className="field">
        <label htmlFor="gift-expiry">Gift certificates sold from now on</label>
        <span id="gift-expiry-hint" className="hint">
          Your choice, and your responsibility. The date is printed on each certificate. Federal law requires at least 5 years.
        </span>
        <select id="gift-expiry" aria-describedby="gift-expiry-hint" value={e.choice === null ? "state" : String(e.choice)} disabled={!canManage} onChange={(ev) => choose(ev.target.value)}>
          <option value="state">{e.state ? `Your state's suggestion (${yearsText(e.stateYears).toLowerCase()})` : "Never expire (no state chosen)"}</option>
          {GIFT_EXPIRE_CHOICES.map((y) => (
            <option key={y} value={String(y)}>
              {yearsText(y || null)}
            </option>
          ))}
        </select>
      </div>
      <p className="hint" style={{ margin: 0 }}>
        {giftRuleText(e.state)} {e.state ? "" : "Choose your state under Branding."}
      </p>
      {e.warning && (
        <p className="warning-text" style={{ margin: 0 }}>
          <strong>Heads up:</strong> {e.warning}
        </p>
      )}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
    </section>
  );
}

/** Where the business is: its state's rules (gift certificate expiration) follow. Owners and admins change it. */
export function StateSetting() {
  const { business, reload } = useCurrentBusiness();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  if (!business) return null;
  const canManage = business.permissions.includes("business:manage");

  async function choose(state: string) {
    setMessage(null);
    if (!state) return;
    try {
      await api(`/api/businesses/${business!.id}/state`, { method: "PUT", body: { state } });
      setMessage({ kind: "success", text: `Saved. ${giftRuleText(state)} You choose under Gift certificates, Expiration.` });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="state-title">
      <h2 id="state-title" style={{ margin: 0 }}>
        Where your business is
      </h2>
      <div className="field">
        <label htmlFor="business-state">State</label>
        <span id="business-state-hint" className="hint">
          Used to suggest your state's gift certificate rule.
        </span>
        <select id="business-state" aria-describedby="business-state-hint" value={business.state ?? ""} disabled={!canManage} onChange={(e) => choose(e.target.value)}>
          {!business.state && <option value="">Choose your state</option>}
          {US_STATES.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      {message ? <Alert kind={message.kind}>{message.text}</Alert> : <p className="hint" style={{ margin: 0 }}>{giftRuleText(business.state)}</p>}
    </section>
  );
}

/** Cash or accrual: how the reports count income. Owners and admins change it. */
export function BasisSetting() {
  const { business, reload } = useCurrentBusiness();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [basis, setBasis] = useState<AccountingBasis | null>(null);
  if (!business) return null;
  const current = basis ?? business.accountingBasis;
  const canManage = business.permissions.includes("business:manage");

  async function choose(next: AccountingBasis) {
    setMessage(null);
    setBasis(next);
    try {
      await api(`/api/businesses/${business!.id}/accounting-basis`, { method: "PUT", body: { basis: next } });
      setMessage({ kind: "success", text: next === "cash" ? "Saved. Reports now use the cash basis." : "Saved. Reports now use the accrual basis." });
      reload();
    } catch (err) {
      setBasis(null);
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="basis-title">
      <h2 id="basis-title" style={{ margin: 0 }}>
        How income is counted
      </h2>
      <fieldset disabled={!canManage}>
        <legend className="legend">Use the method you file taxes with (ask your tax preparer; it's line F of Schedule C)</legend>
        <div className="choice-list">
          <label className="choice">
            <input type="radio" name="basis" checked={current === "cash"} onChange={() => choose("cash")} />
            <span>
              <strong>Cash basis</strong>
              <span className="hint">Income the day the money comes in. A gift certificate counts the day it is sold.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name="basis" checked={current === "accrual"} onChange={() => choose("accrual")} />
            <span>
              <strong>Accrual basis</strong>
              <span className="hint">
                Income when it is earned. A package is owed (a short-term liability) until its sessions are used. A gift certificate is owed (a long-term liability) until it is used or expires; either way it then counts as income.
              </span>
            </span>
          </label>
        </div>
      </fieldset>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
    </section>
  );
}
