import { useState } from "react";
import { US_STATES, giftLaw, stateName, type AccountingBasis } from "@sas/core";
import { Alert } from "./Alert";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

/** The gift certificate rule for a state, in one sentence. */
export function giftRuleText(state: string | null | undefined): string {
  const law = giftLaw(state);
  if (!state) return "Choose your state so gift certificates follow its rules. Until then they never expire.";
  return law.years
    ? `In ${stateName(state)}, gift certificates expire ${law.years} years after purchase, and the date is printed on each one. ${law.law}.`
    : `In ${stateName(state)}, gift certificates never expire. ${law.law}.`;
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
      setMessage({ kind: "success", text: `Saved. ${giftRuleText(state)} Certificates already sold keep what is printed on them.` });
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
          Gift certificates follow your state's rules.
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
                Income when it is earned. A gift certificate counts when it is used, or at the end of the year after its sale if it's still unused (the federal tax limit).
              </span>
            </span>
          </label>
        </div>
      </fieldset>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
    </section>
  );
}
