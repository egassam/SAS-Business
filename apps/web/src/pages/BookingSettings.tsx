import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { isSlug } from "@sas/core";
import { Alert } from "../components/Alert";
import { DepositSettings } from "../components/DepositSettings";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { scheduling, type Service } from "../lib/scheduling";

type PortalMode = "off" | "testing" | "everyone";
const PORTAL_CHOICES: Array<{ id: PortalMode; label: string; hint: string }> = [
  { id: "off", label: "Off", hint: "" },
  {
    id: "testing",
    label: "Testing: only clients I invite",
    hint: "Invite clients one at a time from their client page. Nobody else can sign in, and the portal stays out of your other emails and pages.",
  },
  {
    id: "everyone",
    label: "On for everyone",
    hint: "Any client with an email address on file can sign in. Your booking page, business page and client emails link to it.",
  },
];

interface InviteCounts {
  toInvite: number;
  sending: number;
  sent: number;
  failed: number;
}

interface Settings {
  enabled: boolean;
  portalEnabled: boolean;
  /** Only invited clients can sign in; other emails and pages leave the portal out. */
  portalTesting: boolean;
  slug: string;
  daysAhead: number;
  noticeHours: number;
  bufferMinutes: number;
  staffWithHours: number;
}

/** Owner settings for the public booking page. */
export function BookingSettings() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<Settings | null>(null);
  const [services, setServices] = useState<Array<Service & { bookable?: boolean }>>([]);
  const [bookable, setBookable] = useState<string[]>([]);
  const [qr, setQr] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [savedMode, setSavedMode] = useState<PortalMode>("off");

  // Reloads only when the business changes: a background refresh of its details must not undo typing.
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId) return;
    // Both arrive before the form shows: saving before the services load would mark none bookable.
    // An answer from an earlier load that arrives late is dropped, so it can't undo typing.
    let current = true;
    Promise.all([api<Settings>(`/api/businesses/${businessId}/booking/settings`), scheduling.services(businessId)]).then(([settings, r]) => {
      if (!current) return;
      const list = r.services as Array<Service & { bookable?: boolean }>;
      setServices(list);
      setBookable(list.filter((x) => x.bookable !== false).map((x) => x.id));
      setS(settings);
      setSavedMode(!settings.portalEnabled ? "off" : settings.portalTesting ? "testing" : "everyone");
    });
    return () => {
      current = false;
    };
  }, [businessId]);
  useEffect(load, [load]);

  const link = s ? `${window.location.origin}/book/${s.slug}` : "";
  useEffect(() => {
    if (!business || !s?.enabled || !isSlug(s.slug)) return setQr(null);
    api<{ svg: string }>(`/api/businesses/${business.id}/booking/qr?url=${encodeURIComponent(link)}`).then((r) => setQr(r.svg)).catch(() => setQr(null));
  }, [business, s?.enabled, s?.slug, link]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("business:manage")) return <Alert kind="info">Only the owner can change online booking.</Alert>;
  if (!s) return <p role="status">Loading…</p>;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await api(`/api/businesses/${business!.id}/booking/settings`, {
        method: "PUT",
        body: { enabled: s!.enabled, portalEnabled: s!.portalEnabled, portalTesting: s!.portalTesting, slug: s!.slug, daysAhead: s!.daysAhead, noticeHours: s!.noticeHours, bufferMinutes: s!.bufferMinutes, bookableServiceIds: bookable },
      });
      setMessage({ kind: "success", text: `${s!.enabled ? "Online booking is on." : "Online booking settings saved."}${!s!.portalEnabled ? "" : s!.portalTesting ? " The client portal is in testing: only clients you invite can sign in." : " The client portal is on."}` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  const num = (v: string) => Number(v.replace(/\D/g, "")) || 0;

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="A page where clients pick a service and an open time themselves.">Online booking</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {s.staffWithHours === 0 && (
        <Alert kind="info">
          Set your <Link to="/availability">working hours</Link> first. Online booking only offers times inside them.
        </Alert>
      )}

      <form className="card stack" onSubmit={save} noValidate>
        <label className="choice">
          <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
          <span>
            <strong>Turn on online booking</strong>
          </span>
        </label>
        <fieldset className="stack" style={{ gap: "0.5rem" }} aria-describedby="portal-what">
          <legend className="legend">Client portal</legend>
          <span className="hint" id="portal-what">
            Clients sign in with a code emailed to the address you have for them, to see their appointments, change or cancel them, fill in forms, see receipts, pay what they
            owe and choose their emails. Works with online booking on or off.
          </span>
          {PORTAL_CHOICES.map((c) => (
            <label key={c.id} className="choice">
              <input
                type="radio"
                name="portal"
                checked={(!s.portalEnabled ? "off" : s.portalTesting ? "testing" : "everyone") === c.id}
                onChange={() => setS({ ...s, portalEnabled: c.id !== "off", portalTesting: c.id === "testing" })}
              />
              <span>
                <strong>{c.label}</strong>
                {c.hint && <span className="hint">{c.hint}</span>}
              </span>
            </label>
          ))}
        </fieldset>
        <Field
          label="Booking page name"
          hint="Lowercase letters, numbers and dashes. It becomes part of the page's address."
          value={s.slug}
          onChange={(e) => setS({ ...s, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
          error={s.slug && !isSlug(s.slug) ? "Use 3 to 50 letters, numbers and dashes." : undefined}
        />
        <fieldset>
          <legend className="legend">Services clients can book online</legend>
          <div className="choice-list">
            {services.map((svc) => (
              <label key={svc.id} className="choice">
                <input type="checkbox" checked={bookable.includes(svc.id)} onChange={(e) => setBookable(e.target.checked ? [...bookable, svc.id] : bookable.filter((x) => x !== svc.id))} />
                <span>
                  {svc.name}
                  <span className="hint" style={{ display: "block" }}>
                    {svc.durationMinutes} minutes
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="row">
          <Field label="How many days ahead" inputMode="numeric" value={String(s.daysAhead)} onChange={(e) => setS({ ...s, daysAhead: num(e.target.value) })} />
          <Field label="Minimum notice in hours" inputMode="numeric" value={String(s.noticeHours)} onChange={(e) => setS({ ...s, noticeHours: num(e.target.value) })} />
          <Field label="Minutes between appointments" hint="Time to reset the room. Online, times are offered back to back with this gap, so no small gaps are left." inputMode="numeric" value={String(s.bufferMinutes)} onChange={(e) => setS({ ...s, bufferMinutes: num(e.target.value) })} />
        </div>
        <button className="btn" type="submit">
          Save online booking
        </button>
      </form>

      <DepositSettings key={bookable.join()} businessId={business.id} bookable={bookable} />

      {savedMode !== "off" && isSlug(s.slug) && (
        <section className="card stack" aria-labelledby="portal-link-title">
          <h2 id="portal-link-title">Your client portal</h2>
          <p>
            <a href={`${window.location.origin}/portal/${s.slug}`} target="_blank" rel="noreferrer">
              {`${window.location.origin}/portal/${s.slug}`}
            </a>
          </p>
          {savedMode === "testing" ? (
            <p className="hint">
              In testing: only clients you invite can sign in. To invite someone, open them in <Link to="/clients">Clients</Link> and choose Invite to the client portal. When
              you're happy with it, choose On for everyone above and save.
            </p>
          ) : (
            <p className="hint">Share it with clients, or put it on your website. Your booking page and business page link to it too.</p>
          )}
        </section>
      )}

      {savedMode === "everyone" && <InviteAll businessId={business.id} />}

      {s.enabled && isSlug(s.slug) && (
        <section className="card stack" aria-labelledby="link-title">
          <h2 id="link-title">Your booking page</h2>
          <p>
            <a href={link} target="_blank" rel="noreferrer">
              {link}
            </a>
          </p>
          {qr && <div className="qr" role="img" aria-label="QR code for your booking page" dangerouslySetInnerHTML={{ __html: qr }} />}
          <p className="hint">Print the code for your front desk, or open the page on a tablet.</p>
        </section>
      )}
    </div>
  );
}

/** "Invite all clients": the invitation to every client with an email address who hasn't had one. */
function InviteAll({ businessId }: { businessId: string }) {
  const [counts, setCounts] = useState<InviteCounts | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    api<InviteCounts>(`/api/businesses/${businessId}/portal/invites`).then(setCounts).catch(() => setCounts(null));
  }, [businessId]);
  useEffect(load, [load]);
  // While invitations are going out, the numbers are refreshed.
  useEffect(() => {
    if (!counts?.sending) return;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [counts, load]);

  if (!counts) return null;
  const people = (n: number) => `${n} ${n === 1 ? "client" : "clients"}`;

  async function send() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ queued: number }>(`/api/businesses/${businessId}/portal/invite-all`, { method: "POST", body: {} });
      setMessage({ kind: "success", text: r.queued ? `Sending the invitation to ${people(r.queued)}.` : "Everyone with an email address has already been invited." });
      setConfirming(false);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not send the invitations." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="invite-all-title">
      <h2 id="invite-all-title">Invite all clients</h2>
      <p className="hint">
        Emails the portal invitation to every client with an email address who hasn't had one yet. A family on one email address gets one email.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p role="status">
        {counts.sending ? `Sending: ${counts.sending} left. ` : ""}
        {counts.sent ? `${people(counts.sent)} invited so far. ` : ""}
        {counts.failed ? `${counts.failed} couldn't be sent. ` : ""}
        {counts.toInvite ? `${people(counts.toInvite)} not invited yet.` : "Everyone with an email address has been invited."}
      </p>
      {counts.toInvite > 0 &&
        (confirming ? (
          <div className="stack">
            <p>
              <strong>Send the invitation to {people(counts.toInvite)} now?</strong>
            </p>
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={send}>
                Yes, send to {people(counts.toInvite)}
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button type="button" className="btn" onClick={() => setConfirming(true)}>
              Invite all clients
            </button>
          </div>
        ))}
    </section>
  );
}
