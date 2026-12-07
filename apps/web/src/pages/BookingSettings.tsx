import { useCallback, useEffect, useState, type FormEvent } from "react";
import { isPrivateAddress } from "../lib/ads";
import { Link } from "react-router";
import { isSlug } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { scheduling, type Service } from "../lib/scheduling";

interface Settings {
  enabled: boolean;
  portalEnabled: boolean;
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
        body: { enabled: s!.enabled, portalEnabled: s!.portalEnabled, slug: s!.slug, daysAhead: s!.daysAhead, noticeHours: s!.noticeHours, bufferMinutes: s!.bufferMinutes, bookableServiceIds: bookable },
      });
      setMessage({ kind: "success", text: `${s!.enabled ? "Online booking is on." : "Online booking settings saved."}${s!.portalEnabled ? " The client portal is on." : ""}` });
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
      {isPrivateAddress() && (
        <Alert kind="info">
          This copy of No SAS Business runs on your own computer, so your booking page only opens on your own Wi-Fi (for example on a tablet at your front desk). Clients can
          book from home with the online app.
        </Alert>
      )}

      <form className="card stack" onSubmit={save} noValidate>
        <label className="choice">
          <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
          <span>
            <strong>Turn on online booking</strong>
          </span>
        </label>
        <label className="choice">
          <input type="checkbox" checked={s.portalEnabled} onChange={(e) => setS({ ...s, portalEnabled: e.target.checked })} />
          <span>
            <strong>Turn on the client portal</strong>
            <span className="hint">
              Clients sign in with a code emailed to the address you have for them, to see their appointments, change or cancel them, fill in forms, see receipts and choose
              their emails. Works with online booking on or off.
            </span>
          </span>
        </label>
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

      {s.portalEnabled && isSlug(s.slug) && (
        <section className="card stack" aria-labelledby="portal-link-title">
          <h2 id="portal-link-title">Your client portal</h2>
          <p>
            <a href={`${window.location.origin}/portal/${s.slug}`} target="_blank" rel="noreferrer">
              {`${window.location.origin}/portal/${s.slug}`}
            </a>
          </p>
          <p className="hint">Share it with clients, or put it on your website. Your booking page and business page link to it too.</p>
        </section>
      )}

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
