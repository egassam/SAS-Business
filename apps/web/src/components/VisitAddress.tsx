import { useState } from "react";
import { SERVICE_PLACE_LABELS } from "@sas/core";
import { addresses, type JobAddress } from "../lib/addresses";
import { ApiError } from "../lib/api";
import type { Visit } from "../lib/scheduling";
import { AddressForm } from "./AddressForm";
import { Directions } from "./Directions";

/** Where the job is, on the visit: directions, the private access notes, and a way to change which address it's at. */
export function VisitAddress({ businessId, visit, canChange, canAdd, onDone }: { businessId: string; visit: Visit; canChange: boolean; canAdd: boolean; onDone: (message: string) => void }) {
  const [list, setList] = useState<JobAddress[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [choice, setChoice] = useState(visit.address?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : "That didn't work. Try again.");

  async function open() {
    setError(null);
    try {
      const l = await addresses.list(businessId, visit.clientId);
      setList(l);
      setAdding(l.length === 0 && canAdd);
      if (!l.some((a) => a.id === choice)) setChoice(visit.address ? "" : (l[0]?.id ?? ""));
    } catch (e) {
      fail(e);
    }
  }
  async function save(id: string | null, label?: string) {
    setBusy(true);
    setError(null);
    try {
      await addresses.setVisit(businessId, visit.appointmentId, id);
      onDone(id ? `${visit.repeating ? "Every visit in the series is" : "The visit is"} now at ${label}.` : "The address was taken off the visit.");
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  }
  return (
    <section className="stack" style={{ gap: "0.5rem" }} aria-label="Job address">
      {visit.address ? (
        <p style={{ margin: 0, overflowWrap: "anywhere", whiteSpace: "pre-line" }}>
          <strong>{visit.address.label}:</strong> {visit.address.address}
        </p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>{visit.place && visit.place !== "client" ? `${SERVICE_PLACE_LABELS[visit.place]}.` : "No address for this visit."}</p>
      )}
      {visit.accessNotes && (
        <p style={{ margin: 0, overflowWrap: "anywhere", whiteSpace: "pre-line" }}>
          <strong>Access:</strong> {visit.accessNotes}
        </p>
      )}
      {!list && (
        <div className="row">
          {visit.address && <Directions address={visit.address.address} label={visit.address.label} />}
          {canChange && (
            <button type="button" className="btn btn-secondary" onClick={() => void open()}>{visit.address ? "Change address" : "Add an address"}</button>
          )}
        </div>
      )}
      {list &&
        (adding ? (
          <AddressForm
            businessId={businessId}
            clientId={visit.clientId}
            from={null}
            first={list.length === 0}
            onSaved={(l, id) => void save(id, l.find((a) => a.id === id)?.label)}
            onCancel={() => (list.length ? setAdding(false) : setList(null))}
          />
        ) : (
          <>
            <div className="field">
              <label htmlFor="visit-address">Address</label>
              <select id="visit-address" value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="">No address</option>
                {list.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}: {a.address.replace(/\s+/g, " ")}</option>
                ))}
              </select>
            </div>
            {visit.repeating && <p className="hint" style={{ margin: 0 }}>Changes the address for every visit in the series.</p>}
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => void save(choice || null, list.find((a) => a.id === choice)?.label)}>{busy ? "Saving…" : "Save"}</button>
              {canAdd && <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)}>Add a new one</button>}
              <button type="button" className="btn btn-secondary" onClick={() => setList(null)}>Cancel</button>
            </div>
          </>
        ))}
      {error && <p className="error-text" role="alert" style={{ margin: 0 }}>{error}</p>}
    </section>
  );
}
