import { useEffect, useRef, useState } from "react";
import { addresses, type JobAddress } from "../lib/addresses";
import { ApiError } from "../lib/api";
import { AddressForm } from "./AddressForm";
import { Alert } from "./Alert";
import { Directions } from "./Directions";

/** Where this client's jobs are (owner, 2026-12-24): several, each with a name; the main one fills in when booking. */
export function ClientAddresses({ businessId, clientId, canEdit }: { businessId: string; clientId: string; canEdit: boolean }) {
  const [list, setList] = useState<JobAddress[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    addresses.list(businessId, clientId).then(setList).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "The addresses didn't load." }));
  }, [businessId, clientId]);
  if (!list) return message ? <Alert kind="error">{message.text}</Alert> : null;

  const saved = (next: JobAddress[]) => {
    setList(next);
    setEditing(null);
    setMessage({ kind: "success", text: "Address saved." });
    heading.current?.focus();
  };
  async function remove(a: JobAddress) {
    if (!window.confirm(`Take ${a.label} off this client? Visits already booked there keep it.`)) return;
    try {
      setList((await addresses.remove(businessId, clientId, a.id)).addresses);
      setMessage({ kind: "success", text: `${a.label} was taken off.` });
      heading.current?.focus();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Try again." });
    }
  }
  const form = (from: JobAddress | null) => <AddressForm businessId={businessId} clientId={clientId} from={from} first={list.length === 0} onSaved={saved} onCancel={() => setEditing(null)} />;
  return (
    <section className="card stack" aria-labelledby="addresses-title" id="addresses">
      <h2 id="addresses-title" ref={heading} tabIndex={-1} style={{ margin: 0 }}>Job addresses</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {list.length === 0 && editing !== "new" && <p className="muted" style={{ margin: 0 }}>None yet.</p>}
      {list.length > 0 && (
        <ul className="plain-list stack" style={{ marginTop: "0.5rem", gap: "1rem" }}>
          {list.map((a) => (
            <li key={a.id} className="stack" style={{ gap: "0.5rem" }}>
              {editing === a.id ? (
                form(a)
              ) : (
                <>
                  <div>
                    <strong>{a.label}</strong> {a.main && list.length > 1 && <span className="badge">Main</span>}
                    <p style={{ margin: 0, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{a.address}</p>
                    {a.accessNotes && (
                      <p className="hint" style={{ margin: 0, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>
                        <strong>Access:</strong> {a.accessNotes}
                      </p>
                    )}
                    {a.notesHidden && <p className="hint" style={{ margin: 0 }}>Has access notes for the owner and the staff on that job.</p>}
                  </div>
                  <div className="row">
                    <Directions address={a.address} label={a.label} />
                    {canEdit && (
                      <>
                        <button type="button" className="btn btn-secondary" onClick={() => { setMessage(null); setEditing(a.id); }}>
                          Change<span className="visually-hidden"> {a.label}</span>
                        </button>
                        <button type="button" className="btn btn-secondary" onClick={() => void remove(a)}>
                          Take off<span className="visually-hidden"> {a.label}</span>
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit &&
        (editing === "new" ? (
          form(null)
        ) : (
          editing === null && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => { setMessage(null); setEditing("new"); }}>Add an address</button>
            </div>
          )
        ))}
    </section>
  );
}
