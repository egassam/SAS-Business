import { useEffect, useId, useState } from "react";
import { ApiError } from "../lib/api";
import { practice, viewing, type ViewPage } from "../lib/practice";
import { scheduling } from "../lib/scheduling";

/**
 * Practice business only (owner, 2026-12-23): opens a fake client's workouts or portal with no emailed code. With no
 * client given, the person picks one. Opens in this tab, so it also works in the app on a phone's home screen.
 */
export function ViewAsClient({ businessId, client }: { businessId: string; client?: { id: string; name: string } }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Array<{ id: string; name: string }> | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || client) return;
    let on = true;
    scheduling
      .clients(businessId)
      .then((r) => {
        if (!on) return;
        setList(r.clients);
        setPicked((p) => (r.clients.some((c) => c.id === p) ? p : (r.clients[0]?.id ?? "")));
      })
      .catch((e) => on && setError(e instanceof ApiError ? e.message : "Could not load the clients."));
    return () => {
      on = false;
    };
  }, [open, client, businessId]);

  const who = client ?? list?.find((c) => c.id === picked);
  async function view(page: ViewPage) {
    if (!who) return;
    setBusy(true);
    setError(null);
    try {
      const r = await practice.viewAs(businessId, who.id, page);
      viewing.start({ name: who.name, back: window.location.pathname + window.location.search, signOut: r.signOut });
      window.location.assign(r.path);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not open it. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        View as client{client && <span className="visually-hidden">: {client.name}</span>}
      </button>
      <div id={id} hidden={!open} className={open ? "stack" : undefined}>
        {!client &&
          (list === null ? (
            !error && <p role="status" style={{ margin: 0 }}>Loading…</p>
          ) : list.length === 0 ? (
            <p style={{ margin: 0 }}>There are no clients yet.</p>
          ) : (
            <div className="field">
              <label htmlFor={`${id}-who`}>Which client?</label>
              <select id={`${id}-who`} value={picked} onChange={(e) => setPicked(e.target.value)}>
                {list.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          ))}
        {who && (
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => void view("workouts")}>
              Their workouts
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void view("portal")}>
              Their portal
            </button>
          </div>
        )}
        {error && (
          <p role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
