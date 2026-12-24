import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../lib/api";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { OpenMembership } from "./PortalMembership";

interface PortalClient {
  id: string;
  name: string;
  email: string;
  phone: string;
  /** A child whose parent is the contact. */
  student?: boolean;
  /** Their saved job addresses, where the business comes to the client. */
  addresses?: Array<{ id: string; label: string; address: string }>;
  /** Already on a membership here. */
  member: boolean;
  /** Their membership, when the person signed in is the one who pays for it: it opens from here. */
  membershipId: string | null;
}

/** Where each request goes: from anyone, and from someone signed in to the client portal. */
const SEND = {
  book: (slug: string) => [`/api/book/${slug}`, `/api/portal/${slug}/book`],
  waitlist: (slug: string) => [`/api/book/${slug}/waitlist`, `/api/portal/${slug}/waitlist`],
  class: (slug: string) => [`/api/classes/${slug}/book`, `/api/portal/${slug}/class-book`],
  pack: (slug: string) => [`/api/classes/${slug}/pack/buy`, `/api/portal/${slug}/class-pack`],
  join: (slug: string) => [`/api/join/${slug}`, `/api/portal/${slug}/join`],
  gift: (slug: string) => [`/api/gift/${slug}/buy`, `/api/portal/${slug}/gift-buy`],
} as const;

const digits = (v: string) => v.replace(/\D/g, "").slice(-10);

/**
 * Who is booking, joining the waitlist, or buying a class pack, membership or gift certificate. A client signed in to the portal gets their name, email and phone filled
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

  /** Sends the request: as the signed-in client, or as anyone. */
  async function send<T>(what: keyof typeof SEND, body: object): Promise<T> {
    const [open, own] = SEND[what](encodeURIComponent(slug));
    if (!client) return api<T>(open!, { body: { ...body, name, email, phone } });
    try {
      return await api<T>(own!, { body: { ...body, name, email, phone, clientId, ...(newPhone && savePhone ? { savePhone: true } : {}) } });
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
      {d.clients.length > 1 && <WhoPicker details={d} who={who} />}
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

/** Who a gift certificate is from. Signed in, it's filled in; a change is for that gift only (owner, 2026-12-23). */
export function GiftFromFields({ details: d }: { details: ClientDetails }) {
  const changed = !!d.client && (d.name.trim() !== d.client.name || d.email.trim().toLowerCase() !== d.client.email.toLowerCase());
  return (
    <>
      {d.clients.length > 1 && <WhoPicker details={d} who="Who is buying it?" />}
      {d.clients.length > 0 && (
        <>
          <p className="hint" style={{ margin: 0 }}>
            {d.client ? (changed ? "Changed for this gift only. Your record stays the same." : "Filled in from your client portal. You can change it for this gift.") : ""}
          </p>
          <div>
            <button type="button" className="btn btn-secondary" onClick={d.notMe}>
              {d.clients.length > 1 ? "None of these" : `Not ${d.client?.name}?`}
            </button>
          </div>
        </>
      )}
      {(d.clients.length === 0 || d.client) && (
        <>
          <Field label="Your name" autoComplete="name" hint="Shown on the gift certificate as who it's from." maxLength={80} value={d.name} onChange={(e) => d.setName(e.target.value)} />
          <Field label="Your email" type="email" autoComplete="email" hint="Your receipt is sent here." maxLength={254} value={d.email} onChange={(e) => d.setEmail(e.target.value)} />
        </>
      )}
    </>
  );
}

/**
 * Signed in, for classes, packs and memberships: who it's for, where the emails go and their phone. Everything about these
 * goes to the email on their record, so it isn't typed here. Signed out: `children`, the page's own fields.
 */
export function OwnDetails({ details: d, who, emailFor, phoneLabel, memberNote, children, slug }: { slug: string; details: ClientDetails; who: string; emailFor: string; phoneLabel: string; memberNote: (name: string, pays: boolean) => string; children: ReactNode }) {
  if (!d.clients.length) return <>{children}</>;
  return (
    <>
      {d.clients.length > 1 && <WhoPicker details={d} who={who} />}
      {d.client && (
        <p style={{ margin: 0, overflowWrap: "anywhere" }}>
          {d.clients.length === 1 && <strong style={{ display: "block" }}>{d.client.name}</strong>}
          {d.client.email && `${emailFor} ${d.client.email}. `}
          <span className="hint">Filled in from your client portal, where you can change your email.</span>
        </p>
      )}
      <div>
        <button type="button" className="btn btn-secondary" onClick={d.notMe}>
          {d.clients.length > 1 ? "None of these" : `Not ${d.client?.name}?`}
        </button>
      </div>
      {d.client?.member && (
        <Alert kind="info">
          <p style={{ margin: 0 }}>{memberNote(d.client.name, !!d.client.membershipId)}</p>
          {d.client.membershipId && <OpenMembership slug={slug} id={d.client.membershipId} />}
        </Alert>
      )}
      {d.client && <Field label={phoneLabel} type="tel" autoComplete="tel" maxLength={30} value={d.phone} onChange={(e) => d.setPhone(e.target.value)} hint={d.newPhone && d.phone ? "This becomes the phone number on your record." : undefined} />}
    </>
  );
}

function WhoPicker({ details: d, who }: { details: ClientDetails; who: string }) {
  return (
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
  );
}

/** The way back for someone who came from the portal. */
export const BackToPortal = ({ slug, details }: { slug: string; details: ClientDetails }) =>
  details.clients.length > 0 ? (
    <p className="hint">
      <a href={`/portal/${slug}`}>Back to your client portal</a>
    </p>
  ) : null;
