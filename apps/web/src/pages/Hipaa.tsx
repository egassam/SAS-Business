import { useEffect, useState } from "react";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

/**
 * Whether HIPAA applies to the business (owner only, 2026-12-11). It starts from the business type and the owner
 * can change it. Where it doesn't apply, waitlist entries are seen by everyone who takes bookings; encryption, the
 * activity log and keeping health details out of emails stay on either way.
 */
export function Hipaa() {
  const { business, reload } = useCurrentBusiness();
  const [choice, setChoice] = useState<boolean | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (business) setChoice(business.hipaa);
  }, [business]);

  if (!business || choice === null) return null;
  const isOwner = business.permissions.includes("business:manage");
  const changed = choice !== business.hipaa;

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/businesses/${business!.id}/hipaa`, { method: "PUT", body: { hipaa: choice } });
      reload();
      setMessage({ kind: "success", text: choice ? "Saved: HIPAA applies to your business." : "Saved: HIPAA doesn't apply to your business." });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle>HIPAA</PageTitle>
      <p>
        HIPAA applies to health care providers who bill health insurance electronically, such as medical, dental and chiropractic practices, and to some massage
        and wellness practices. Salons, trainers and shops usually aren't covered. If you're not sure, ask your accountant or lawyer, and keep it on Yes.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <fieldset className="stack" style={{ gap: "0.5rem" }} disabled={!isOwner}>
        <legend className="legend">Does HIPAA apply to your business?</legend>
        <label className="choice">
          <input type="radio" name="hipaa" checked={choice} onChange={() => setChoice(true)} />
          <span>
            <strong>Yes</strong>
            <span className="hint">The strictest privacy rules everywhere in the app.</span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name="hipaa" checked={!choice} onChange={() => setChoice(false)} />
          <span>
            <strong>No</strong>
            <span className="hint">Everyone who takes bookings sees everyone on the waitlist. Intake forms, insurance statements and emergency access leave the More menu.</span>
          </span>
        </label>
      </fieldset>
      {!choice && business.hipaa && (
        <Alert kind="info">
          Only choose No if HIPAA really doesn't apply to your business. Everyone on your team who takes bookings will see every name, email and phone number on the
          waitlist. Encryption, the activity log and keeping health details out of emails stay on either way.
        </Alert>
      )}
      {isOwner ? (
        <button className="btn" type="button" onClick={save} disabled={busy || !changed}>
          {busy ? "Saving…" : "Save"}
        </button>
      ) : (
        <p className="hint">Only the owner can change this.</p>
      )}
      <p className="hint">Either way, client details are stored encrypted, every look at them is in the activity log, and emails never include health details.</p>
    </div>
  );
}
