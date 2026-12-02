import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { EMPTY_PAGE, PAGE_LIMITS, formatCents, pageProblem, type BusinessPageContent } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { scheduling, type Service } from "../lib/scheduling";

interface Settings extends BusinessPageContent {
  enabled: boolean;
  slug: string;
  bookingOn: boolean;
}

/** Set up the public business page: what it says, which services, and whether it's on. */
export function BusinessPageSettings() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<Settings | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [qr, setQr] = useState<string[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const businessId = business?.id;

  useEffect(() => {
    if (!businessId) return;
    api<Settings>(`/api/businesses/${businessId}/page`)
      .then((r) => setS({ ...EMPTY_PAGE, ...r }))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the page settings." }));
    scheduling.services(businessId).then((r) => setServices(r.services)).catch(() => setServices([]));
  }, [businessId]);

  const link = s ? `${window.location.origin}/p/${s.slug}` : "";
  useEffect(() => {
    if (!businessId || !s?.enabled || !s.slug) return setQr(null);
    api<{ rows: string[] }>(`/api/businesses/${businessId}/marketing/qr?url=${encodeURIComponent(link)}`).then((r) => setQr(r.rows)).catch(() => setQr(null));
  }, [businessId, s?.enabled, s?.slug, link]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Business page</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can change the business page.</Alert>
      </div>
    );
  }
  if (!s) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>;
  const set = (change: Partial<Settings>) => setS({ ...s, ...change });

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const problem = pageProblem(s!);
    if (problem) return setMessage({ kind: "error", text: problem });
    try {
      const { bookingOn: _ignored, ...body } = s!;
      await api(`/api/businesses/${business!.id}/page`, { method: "PUT", body });
      setMessage({ kind: "success", text: s!.enabled ? "Saved. Your page is live." : "Saved. Your page is off; turn it on when it's ready." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  const shown = s.serviceIds.length ? s.serviceIds : services.map((x) => x.id);
  const toggleService = (id: string, on: boolean) => {
    const next = on ? [...new Set([...shown, id])] : shown.filter((x) => x !== id);
    set({ serviceIds: next.length === services.length ? [] : next });
  };

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <p>
        <Link to="/marketing">
          <span aria-hidden="true">‹ </span>Marketing
        </Link>
      </p>
      <PageTitle sub="A simple page about your business to share on Google, Facebook, Instagram and flyers. Uses your logo and colors.">Business page</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <form className="stack" onSubmit={save} noValidate>
        <section className="card stack" aria-labelledby="page-on-title">
          <h2 id="page-on-title">Your page</h2>
          <label className="choice">
            <input type="checkbox" checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            <span>
              <strong>Page is on</strong>
              <span className="hint">Anyone with the link can see it. Turn it off any time.</span>
            </span>
          </label>
          <Field
            label="Page address"
            hint={`Lowercase letters, numbers and dashes. Your page: ${link}`}
            value={s.slug}
            onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
            autoComplete="off"
          />
          {s.enabled && (
            <p style={{ margin: 0 }}>
              <a href={`/p/${s.slug}`} target="_blank" rel="noopener noreferrer">
                See your page<span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            </p>
          )}
          {s.enabled && qr && (
            <div className="row" style={{ alignItems: "center" }}>
              <svg className="page-qr" viewBox={`-2 -2 ${qr.length + 4} ${qr.length + 4}`} role="img" aria-label="QR code for your business page">
                <rect x="-2" y="-2" width={qr.length + 4} height={qr.length + 4} fill="#ffffff" />
                {qr.flatMap((row, y) => [...row].map((c, x) => (c === "1" ? <rect key={`${x}-${y}`} x={x} y={y} width="1.02" height="1.02" fill="#000000" /> : null)))}
              </svg>
              <span className="hint">Print this on flyers or your front desk so people can scan it.</span>
            </div>
          )}
          <p className="hint" style={{ margin: 0 }}>
            While No SAS Business runs on your computer, the page opens only on your Wi-Fi. Once it's online, anyone can open it.
          </p>
        </section>

        <section className="card stack" aria-labelledby="page-words-title">
          <h2 id="page-words-title">What it says</h2>
          <Field label="Tagline (optional)" hint="One line under your name, like Relax, recover and feel like yourself." value={s.tagline} maxLength={PAGE_LIMITS.tagline} onChange={(e) => set({ tagline: e.target.value })} autoComplete="off" />
          <TextArea label="About us (optional)" hint="Who you are, what you do, what makes you different." rows={5} value={s.about} maxLength={PAGE_LIMITS.about} onChange={(e) => set({ about: e.target.value })} />
        </section>

        <section className="card stack" aria-labelledby="page-services-title">
          <h2 id="page-services-title">Services</h2>
          <label className="choice">
            <input type="checkbox" checked={s.showPrices} onChange={(e) => set({ showPrices: e.target.checked })} />
            <span>Show prices</span>
          </label>
          <fieldset className="stack" style={{ gap: "0.4rem" }}>
            <legend className="legend">Services on the page</legend>
            {services.length === 0 && <p className="hint">No services yet. Add them under Services.</p>}
            {services.map((x) => (
              <label key={x.id} className="choice">
                <input type="checkbox" checked={shown.includes(x.id)} onChange={(e) => toggleService(x.id, e.target.checked)} />
                <span>
                  {x.name} <span className="hint">· {x.durationMinutes} min{x.priceCents ? ` · ${formatCents(x.priceCents)}` : ""}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {s.bookingOn ? (
            <p className="hint" style={{ margin: 0 }}>The page shows a Book online button that goes to your booking page.</p>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              Turn on <Link to="/online-booking">Online booking</Link> to add a Book online button.
            </p>
          )}
        </section>

        <section className="card stack" aria-labelledby="page-contact-title">
          <h2 id="page-contact-title">Hours and contact</h2>
          <TextArea
            label="Hours (optional)"
            hint="Leave empty to use your team's working hours from the app. Or type your own, like By appointment."
            rows={3}
            value={s.hoursText}
            maxLength={PAGE_LIMITS.hoursText}
            onChange={(e) => set({ hoursText: e.target.value })}
          />
          <TextArea label="Address (optional)" hint="Adds a Directions button. Leave empty if you're mobile or work from home." rows={2} value={s.address} maxLength={PAGE_LIMITS.address} onChange={(e) => set({ address: e.target.value })} />
          <div className="row">
            <Field label="Phone (optional)" type="tel" value={s.phone} maxLength={PAGE_LIMITS.phone} onChange={(e) => set({ phone: e.target.value })} autoComplete="off" />
            <Field label="Email (optional)" type="email" value={s.email} maxLength={PAGE_LIMITS.email} onChange={(e) => set({ email: e.target.value })} autoComplete="off" />
          </div>
        </section>

        <section className="card stack" aria-labelledby="page-links-title">
          <h2 id="page-links-title">Links (optional)</h2>
          <p className="hint" style={{ margin: 0 }}>Full web addresses, starting with https://.</p>
          <Field label="Website" type="url" value={s.website} onChange={(e) => set({ website: e.target.value })} autoComplete="off" />
          <Field label="Instagram" type="url" hint="Like https://instagram.com/yourname" value={s.instagram} onChange={(e) => set({ instagram: e.target.value })} autoComplete="off" />
          <Field label="Facebook" type="url" value={s.facebook} onChange={(e) => set({ facebook: e.target.value })} autoComplete="off" />
          <Field label="TikTok" type="url" value={s.tiktok} onChange={(e) => set({ tiktok: e.target.value })} autoComplete="off" />
          <Field label="Review link" type="url" hint="Your Google review link (Google Business Profile → Ask for reviews), for a Leave us a review button." value={s.reviewUrl} onChange={(e) => set({ reviewUrl: e.target.value })} autoComplete="off" />
        </section>

        <div>
          <button className="btn" type="submit">
            Save page
          </button>
        </div>
      </form>
    </div>
  );
}
