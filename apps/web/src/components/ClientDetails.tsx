import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { Field } from "./Field";

interface PortalClient {
  id: string;
  name: string;
  email: string;
  phone: string;
}

const digits = (v: string) => v.replace(/\D/g, "").slice(-10);

/**
 * Who is booking (or joining the waitlist). A client signed in to the portal gets their name, email and phone filled
 * in, and it goes on their own record (owner, 2026-12-23). They come from the server, never through the address.
 */
export function useClientDetails(slug: string) {
  const [clients, setClients] = useState<PortalClient[]>([]);
  const [clientId, setClientId] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [savePhone, setSavePhone] = useState(true);
  const client = clients.find((c) => c.id === clientId) ?? null;

  function fill(c: PortalClient | null) {
    setClientId(c?.id ?? "");
    setName(c?.name ?? "");
    setEmail(c?.email ?? "");
    setPhone(c?.phone ?? "");
    setSavePhone(true);
  }

  useEffect(() => {
    // Not signed in is an empty list; if this fails, the form is typed as usual.
    api<{ clients: PortalClient[] }>(`/api/portal/${slug}/booking-details`)
      .then((r) => {
        setClients(r.clients);
        // A family sharing one email picks who it's for.
        if (r.clients.length === 1) fill(r.clients[0]!);
      })
      .catch(() => {});
  }, [slug]);

  const newPhone = !!client && digits(phone) !== digits(client.phone);

  /** Sends the booking or waitlist request: as the signed-in client, or as anyone. */
  async function send<T>(what: "book" | "waitlist", body: object): Promise<T> {
    if (!client) return api<T>(what === "book" ? `/api/book/${slug}` : `/api/book/${slug}/waitlist`, { body: { ...body, name, email, phone } });
    try {
      return await api<T>(`/api/portal/${slug}/${what}`, { body: { ...body, name, email, phone, clientId, ...(newPhone && savePhone ? { savePhone: true } : {}) } });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err;
      setClients([]);
      setClientId("");
      throw new ApiError(401, err.code, "You were signed out of the client portal after 30 minutes without activity. Your details are still filled in: check them and try again.");
    }
  }

  return {
    clients, client, name, email, phone, newPhone, savePhone, setName, setEmail, setPhone, setSavePhone, send,
    pick: (id: string) => fill(clients.find((c) => c.id === id) ?? null),
    /** Someone else is booking on this phone: empty fields, booked like anyone who isn't signed in. */
    notMe: () => {
      setClients([]);
      fill(null);
    },
    ready: !!name && !!email && !!phone && (!clients.length || !!client),
  };
}

export type ClientDetails = ReturnType<typeof useClientDetails>;

/** The name, email and phone fields, with who it's for when signed in. */
export function ClientDetailsFields({ details: d, who, emailHint }: { details: ClientDetails; who: string; emailHint: string }) {
  const emailChanged = !!d.client?.email && d.email.trim().toLowerCase() !== d.client.email.toLowerCase();
  return (
    <>
      {d.clients.length > 1 && (
        <div role="radiogroup" aria-labelledby="details-who" className="stack" style={{ gap: "0.5rem" }}>
          <strong id="details-who">{who}</strong>
          <div className="choice-list">
            {d.clients.map((c) => (
              <label key={c.id} className="choice">
                <input type="radio" name="details-client" checked={d.client?.id === c.id} onChange={() => d.pick(c.id)} />
                <span>{c.name}</span>
              </label>
            ))}
          </div>
        </div>
      )}
      {d.clients.length > 0 && (
        <p className="hint" style={{ margin: 0 }}>
          {d.client ? "Filled in from your client portal. " : ""}
          <button type="button" className="btn btn-secondary" onClick={d.notMe}>
            {d.clients.length > 1 ? "None of these" : `Not ${d.client?.name}?`}
          </button>
        </p>
      )}
      {(d.clients.length === 0 || d.client) && (
        <>
          <Field label="Your name" autoComplete="name" value={d.name} onChange={(e) => d.setName(e.target.value)} />
          <Field
            label="Email"
            type="email"
            autoComplete="email"
            hint={emailChanged ? `${emailHint} The email on your record stays the same; change it in the client portal.` : emailHint}
            value={d.email}
            onChange={(e) => d.setEmail(e.target.value)}
          />
          <Field label="Phone" type="tel" autoComplete="tel" value={d.phone} onChange={(e) => d.setPhone(e.target.value)} />
          {d.newPhone && d.phone && (
            <label className="choice">
              <input type="checkbox" checked={d.savePhone} onChange={(e) => d.setSavePhone(e.target.checked)} />
              <span>
                Save this as my phone number
                {d.client?.phone && <span className="hint">If not, we'll keep calling {d.client.phone}.</span>}
              </span>
            </label>
          )}
        </>
      )}
    </>
  );
}
