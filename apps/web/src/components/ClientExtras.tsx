import { useState, type FormEvent } from "react";
import { birthdayText } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { scheduling, type Client } from "../lib/scheduling";
import { Field } from "./Field";

/**
 * A client's birthday (for the birthday email) and who referred them (for the referral
 * reward). Month and day only: the year isn't needed.
 */
export function ClientExtras({
  businessId, clientId, clientName, birthday, birthDate, referredBy, canEdit, onSaved, onBirthDateCleared,
}: {
  businessId: string;
  clientId: string;
  clientName: string;
  birthday: string;
  /** Given in the client portal to book their own classes, or "". */
  birthDate: string;
  onBirthDateCleared: () => void;
  referredBy: { id: string; name: string } | null;
  canEdit: boolean;
  onSaved: (v: { birthday: string; referredBy: { id: string; name: string } | null }) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [others, setOthers] = useState<Client[] | null>(null);
  const [text, setText] = useState("");
  const [referrer, setReferrer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function start() {
    setSaved(null);
    setError(null);
    setText(birthday ? `${Number(birthday.slice(0, 2))}/${Number(birthday.slice(3))}` : "");
    setReferrer(referredBy?.id ?? "");
    setEditing(true);
    if (!others) {
      try {
        setOthers((await scheduling.clients(businessId)).clients.filter((c) => c.id !== clientId).sort((a, b) => a.name.localeCompare(b.name)));
      } catch {
        setOthers([]);
      }
    }
  }

  async function clearBirthDate() {
    setSaved(null);
    try {
      await api(`/api/businesses/${businessId}/clients/${clientId}/birth-date`, { method: "DELETE" });
      onBirthDateCleared();
      setSaved("Cleared. They'll be asked again in the client portal.");
    } catch (err) {
      setSaved(err instanceof ApiError ? err.message : "That didn't clear. Try again.");
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ birthday: string; referredById: string | null }>(`/api/businesses/${businessId}/clients/${clientId}/details`, {
        method: "PUT",
        body: { birthday: text, referredById: referrer || null },
      });
      const who = r.referredById ? { id: r.referredById, name: others?.find((c) => c.id === r.referredById)?.name ?? referredBy?.name ?? "Another client" } : null;
      onSaved({ birthday: r.birthday, referredBy: who });
      setEditing(false);
      setSaved("Saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }

  return (
    <section className="card stack" aria-labelledby="extras-title">
      <h2 id="extras-title">Birthday and referral</h2>
      {!editing ? (
        <>
          <dl className="extras">
            <div>
              <dt>Birthday</dt>
              <dd>{birthday ? birthdayText(birthday) : "Not added"}</dd>
            </div>
            {birthDate && (
              <div>
                <dt>Date of birth from the client portal</dt>
                <dd>{longDate(birthDate)}</dd>
              </div>
            )}
            <div>
              <dt>Referred by</dt>
              <dd>{referredBy ? referredBy.name : "Nobody added"}</dd>
            </div>
          </dl>
          {canEdit && (
            <div className="row">
              <button className="btn btn-secondary" type="button" onClick={start} aria-label={`Change ${clientName}'s birthday or referral`}>
                Change
              </button>
              {birthDate && (
                <button className="btn btn-secondary" type="button" onClick={() => void clearBirthDate()}>
                  Clear date of birth<span className="visually-hidden"> {clientName} gave</span>
                </button>
              )}
              <span role="status">{saved}</span>
            </div>
          )}
        </>
      ) : (
        <form className="stack" onSubmit={save} noValidate>
          <Field
            label="Birthday (optional)"
            hint="Month and day, like 3/14. For the birthday email. Their next intake form replaces it."
            value={text}
            onChange={(e) => setText(e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            error={error && /birthday/i.test(error) ? error : undefined}
          />
          <div className="field">
            <label htmlFor="referred-by">Referred by (optional)</label>
            <select id="referred-by" value={referrer} onChange={(e) => setReferrer(e.target.value)} disabled={!others}>
              <option value="">Nobody</option>
              {referredBy && !others?.some((c) => c.id === referredBy.id) && <option value={referredBy.id}>{referredBy.name}</option>}
              {(others ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          {error && !/birthday/i.test(error) && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          {error && /birthday/i.test(error) && (
            <p className="visually-hidden" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button className="btn" type="submit">
              Save
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
