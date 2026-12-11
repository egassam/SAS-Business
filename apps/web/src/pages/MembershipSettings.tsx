import { useEffect, useState } from "react";
import { MAX_GRACE_DAYS, WAIVER_MAX } from "@sas/core";
import { Alert } from "../components/Alert";
import { DoorSettings } from "../components/DoorSettings";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { memberships, type MembershipSettings as Settings } from "../lib/memberships";

const GRACE = [0, 1, 3, 5, 7, 10, 14, 21, 30, 45, 60].filter((d) => d <= MAX_GRACE_DAYS);

/**
 * Membership settings (owner) and the membership agreement and waiver: a generic one to use as is, change
 * or replace. Others see the waiver to read it.
 */
export function MembershipSettings() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<Settings | null>(null);
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = business?.permissions.includes("business:manage") ?? false;

  const load = () => {
    if (!business) return;
    memberships
      .settings(business.id)
      .then((r) => {
        setS(r);
        setText(r.waiver.body);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the settings." }));
  };
  useEffect(load, [business]);

  if (!business) return null;
  if (!s) return message ? <Alert kind="error">{message.text}</Alert> : <p role="status">Loading…</p>;

  async function saveSettings(next: { cancelOnline: boolean; graceDays: number }) {
    setMessage(null);
    const before = s;
    setS((x) => (x ? { ...x, ...next } : x));
    try {
      await memberships.saveSettings(business!.id, next);
      setMessage({ kind: "success", text: "Saved." });
    } catch (e) {
      setS(before);
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not save." });
    }
  }

  async function saveWaiver(body: { body: string } | { useDefault: true }) {
    setMessage(null);
    setBusy(true);
    try {
      await memberships.saveWaiver(business!.id, body);
      setMessage({ kind: "success", text: "useDefault" in body ? "The generic agreement is back in use. Members keep the version they signed." : "Agreement saved. New members sign this version; members keep the version they signed." });
      load();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not save the agreement." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle>{owner ? "Membership settings" : "Membership waiver"}</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {owner && (
        <section className="card stack" aria-labelledby="ms-settings">
          <h2 id="ms-settings">Settings</h2>
          <div className="field">
            <label htmlFor="ms-grace">When a payment is late, keep letting the member in for</label>
            <select id="ms-grace" value={s.graceDays} onChange={(e) => saveSettings({ cancelOnline: s.cancelOnline, graceDays: Number(e.target.value) })}>
              {GRACE.map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? "No extra days" : `${d} day${d === 1 ? "" : "s"}`}
                </option>
              ))}
            </select>
            <span className="hint">After that, check-in says access has stopped until the payment is made.</span>
          </div>
          <label className="choice">
            <input type="checkbox" checked={s.cancelOnline} onChange={(e) => saveSettings({ cancelOnline: e.target.checked, graceDays: s.graceDays })} />
            <span>
              <strong>Members may cancel online</strong>
              <span className="hint">Coming with online membership: members cancel from their own link. Staff can always freeze and cancel.</span>
            </span>
          </label>
        </section>
      )}

      {owner && business && <DoorSettings businessId={business.id} />}

      <section className="card stack" aria-labelledby="ms-waiver">
        <h2 id="ms-waiver">Membership agreement and waiver</h2>
        <p className="hint">
          {s.waiver.isDefault ? "You're using the generic agreement." : "You're using your own agreement."} Members read it and type their name to sign when they join. Laws differ by
          state: have a lawyer look it over.
        </p>
        {owner ? (
          <>
            <TextArea label="Agreement" rows={16} maxLength={WAIVER_MAX} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="row">
              <button className="btn" type="button" disabled={busy || !text.trim() || text === s.waiver.body} onClick={() => saveWaiver({ body: text })}>
                Save agreement
              </button>
              {!s.waiver.isDefault && (
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => saveWaiver({ useDefault: true })}>
                  Use the generic agreement
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="waiver-text" tabIndex={0} role="region" aria-label="Agreement text">
            {s.waiver.body}
          </div>
        )}
      </section>
    </div>
  );
}
