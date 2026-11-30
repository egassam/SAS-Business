import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { notes, type ClientDetail as Detail } from "../lib/notes";

/** One client: contact details and their SOAP notes. */
export function ClientDetail() {
  const { clientId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [client, setClient] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (business && clientId) notes.client(business.id, clientId).then(setClient).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load."));
  }, [business, clientId]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !client) return <p role="status">Loading…</p>;
  const canWrite = business.permissions.includes("notes:write");

  async function newNote() {
    try {
      const r = await api<{ id: string }>(`/api/businesses/${business!.id}/notes`, { body: { clientId: client!.id } });
      navigate(`/notes/${r.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start a note.");
    }
  }

  return (
    <div className="stack">
      <PageTitle sub={[client.phone, client.email].filter(Boolean).join(" · ") || undefined}>{client.name}</PageTitle>
      {client.email && business.permissions.includes("phi:write") && (
        <label className="choice">
          <input
            type="checkbox"
            checked={client.emailReminders}
            onChange={async (e) => {
              const enabled = e.target.checked;
              await api(`/api/businesses/${business.id}/clients/${client.id}/reminders`, { method: "PUT", body: { enabled } });
              setClient({ ...client, emailReminders: enabled });
            }}
          />
          <span>
            <strong>Email appointment reminders</strong>
            <span className="hint">Sent to {client.email} when reminders are turned on.</span>
          </span>
        </label>
      )}
      <section className="stack" aria-labelledby="notes-title">
        <h2 id="notes-title">SOAP notes</h2>
        {canWrite && (
          <button className="btn btn-secondary" onClick={newNote} style={{ justifySelf: "start" }}>
            New note (not linked to a visit)
          </button>
        )}
        {client.notes.length === 0 ? (
          <p className="muted">No notes yet. Open a visit on the schedule and choose Write SOAP note.</p>
        ) : (
          <ul className="visit-list">
            {client.notes.map((n) => (
              <li key={n.id}>
                <Link className="card more-link" to={`/notes/${n.id}`}>
                  <strong>
                    {longDate(n.date)} · {n.signed ? "Signed" : "Draft"}
                  </strong>
                  {n.preview && <span className="hint">{n.preview}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
