import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api";
import { Alert } from "./Alert";
import { TextArea } from "./TextArea";

interface InviteState {
  portal: "off" | "testing" | "everyone";
  invitedAt: string | null;
}

/**
 * Invite this client to the client portal (owner, 2026-12-14): an email with the portal's link and
 * how to sign in, plus an optional personal note. Shown while the portal is on, in testing or for everyone.
 */
export function ClientPortalInvite({ businessId, clientId, clientName, email, canSend }: { businessId: string; clientId: string; clientName: string; email: string; canSend: boolean }) {
  const [state, setState] = useState<InviteState | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const url = `/api/businesses/${businessId}/clients/${clientId}/portal-invite`;

  useEffect(() => {
    api<InviteState>(url).then(setState).catch(() => setState(null));
  }, [url]);

  if (!state || state.portal === "off") return null;
  const first = clientName.split(" ")[0];
  const when = state.invitedAt ? new Date(state.invitedAt).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" }) : null;

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ invitedAt: string }>(url, { method: "POST", body: note.trim() ? { note: note.trim() } : {} });
      setState({ ...state!, invitedAt: r.invitedAt });
      setMessage({ kind: "success", text: `Invitation sent to ${email}.` });
      setOpen(false);
      setNote("");
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not send the invitation." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="portal-invite-title">
      <h2 id="portal-invite-title" style={{ margin: 0 }}>
        Client portal
      </h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p style={{ margin: 0 }}>
        {when ? `Invited on ${when}.` : "Not invited yet."}
        {state.portal === "testing" && (
          <span className="hint" style={{ display: "block" }}>
            The portal is in testing: only clients you invite can sign in (<Link to="/online-booking">More, Online booking</Link>).
          </span>
        )}
      </p>
      {!email ? (
        <p className="hint" style={{ margin: 0 }}>
          Add an email address for {first} to invite them.
        </p>
      ) : (
        canSend &&
        (open ? (
          <form className="stack" onSubmit={send} aria-label={`Invite ${clientName} to the client portal`}>
            <p className="hint" style={{ margin: 0 }}>
              {first} gets an email at {email} with the portal's link and how to sign in.
            </p>
            <TextArea
              label="Personal note (optional)"
              hint="Goes at the top of the email. Don't include health or visit details."
              value={note}
              maxLength={600}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="row">
              <button type="submit" className="btn" disabled={busy}>
                Send invitation
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div>
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
              {when ? "Invite again" : "Invite to the client portal"}
            </button>
          </div>
        ))
      )}
    </section>
  );
}
