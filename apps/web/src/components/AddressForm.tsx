import { useState, type FormEvent } from "react";
import { ACCESS_NOTES_MAX, ADDRESS_LABELS, ADDRESS_LABEL_MAX, addressProblem } from "@sas/core";
import { addresses, type JobAddress } from "../lib/addresses";
import { ApiError } from "../lib/api";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { TextArea } from "./TextArea";

/** Adds or changes one job address. */
export function AddressForm({ businessId, clientId, from, first, onSaved, onCancel }: { businessId: string; clientId: string; from: JobAddress | null; /** They have none yet. */ first: boolean; onSaved: (list: JobAddress[], id: string) => void; onCancel: () => void }) {
  const [label, setLabel] = useState(from?.label ?? (first ? ADDRESS_LABELS[0] : ""));
  const [address, setAddress] = useState(from?.address ?? "");
  const [notes, setNotes] = useState(from?.accessNotes ?? "");
  const [main, setMain] = useState(from?.main ?? first);
  const [errors, setErrors] = useState<{ label?: string; address?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    setError(null);
    const next = { ...(label.trim() ? {} : { label: "Give the address a name, such as Home." }), ...(addressProblem(address) ? { address: addressProblem(address)! } : {}) };
    setErrors(next);
    if (Object.keys(next).length) return setError("Please fix the highlighted fields.");
    setBusy(true);
    try {
      // Notes this person can't read stay as they are unless they type new ones.
      const body = { label, address, main, ...(from?.notesHidden && !notes.trim() ? {} : { accessNotes: notes }) };
      if (from) onSaved((await addresses.save(businessId, clientId, from.id, body)).addresses, from.id);
      else {
        const r = await addresses.add(businessId, clientId, body);
        onSaved(r.addresses, r.id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
      setBusy(false);
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={from ? `Change ${from.label}` : "Add an address"}>
      {error && <Alert kind="error">{error}</Alert>}
      <Field label="Name" hint="Such as Home, Rental or Office." maxLength={ADDRESS_LABEL_MAX} value={label} onChange={(e) => setLabel(e.target.value)} error={errors.label} autoComplete="off" />
      <TextArea label="Address" hint="Street, city, state and ZIP code." rows={2} value={address} onChange={(e) => setAddress(e.target.value)} error={errors.address} autoComplete="off" />
      <TextArea
        label="Private access notes (optional)"
        hint={from?.notesHidden ? "There are notes already, which only the owner and the staff on that job can read. What you type here replaces them." : "Gate code, where to park, a dog. Only the owner and the staff on that job see these, and they're never emailed."}
        rows={2}
        maxLength={ACCESS_NOTES_MAX}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      {!first && !from?.main && (
        <label className="choice">
          <input type="checkbox" checked={main} onChange={(e) => setMain(e.target.checked)} />
          <span>
            Main address
            <span className="hint">Filled in when you book.</span>
          </span>
        </label>
      )}
      <div className="row">
        <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : "Save address"}</button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
