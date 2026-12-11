import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { formatCents, mapLink, phoneHref } from "@sas/core";
import { BrandTheme } from "../components/BrandTheme";
import { CancelPolicy } from "../components/CancelPolicy";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError, type BrandPalette } from "../lib/api";

interface PublicPage {
  name: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  tagline: string;
  about: string;
  address: string;
  phone: string;
  phoneVia?: string;
  email: string;
  website: string;
  instagram: string;
  facebook: string;
  tiktok: string;
  reviewUrl: string;
  hoursText: string;
  services: Array<{ name: string; durationMinutes: number; priceCents: number | null }>;
  hours: Array<{ day: string; text: string }> | null;
  bookingPath: string | null;
  portalPath?: string | null;
  joinPath?: string | null;
  cancelPolicy?: string[];
}

/** Sets the page's title and description (what search engines and link previews show). */
function useMeta(title: string, description: string) {
  useEffect(() => {
    if (!title) return;
    document.title = title;
    let tag = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const before = tag?.content;
    if (!tag) {
      tag = document.createElement("meta");
      tag.name = "description";
      document.head.appendChild(tag);
    }
    tag.content = description;
    return () => {
      if (tag && before !== undefined) tag.content = before;
    };
  }, [title, description]);
}

/** The business's public page: who they are, what they offer and how to book. No sign-in. */
export function PublicBusinessPage() {
  const { slug } = useParams();
  // An ad's code carries through to the booking page, so the booking counts for that ad.
  const [search] = useSearchParams();
  const ad = /^[a-z0-9-]{1,40}$/.test(search.get("ad") ?? "") ? search.get("ad") : null;
  const [p, setP] = useState<PublicPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<PublicPage>(`/api/page/${slug}`)
      .then(setP)
      .catch((e) => setError(e instanceof ApiError && e.status === 404 ? "This page is not available." : "This page could not be loaded. Please try again."));
  }, [slug]);
  useMeta(p ? `${p.name}${p.tagline ? ` · ${p.tagline}` : ""}` : "", p ? [p.tagline, p.about].filter(Boolean).join(" ").slice(0, 160) : "");

  if (error) {
    return (
      <main className="booking" id="main">
        <h1>{error}</h1>
      </main>
    );
  }
  if (!p) {
    return (
      <main className="booking" id="main">
        <p role="status">Loading…</p>
      </main>
    );
  }
  const links = [
    ["Website", p.website],
    ["Instagram", p.instagram],
    ["Facebook", p.facebook],
    ["TikTok", p.tiktok],
  ].filter(([, url]) => url) as Array<[string, string]>;
  const tel = p.phone.replace(/[^\d+]/g, "");

  return (
    <main className="booking stack biz-page" id="main">
      <BrandTheme palette={p.palette} />
      <header className="biz-hero">
        {p.logoUrl && <img src={p.logoUrl} alt="" className="biz-logo" />}
        <h1>{p.name}</h1>
        {p.tagline && <p className="biz-tagline">{p.tagline}</p>}
        <div className="row biz-actions">
          {p.bookingPath && (
            <a className="btn" href={ad ? `${p.bookingPath}?ad=${ad}` : p.bookingPath}>
              Book online
            </a>
          )}
          {tel && (
            <a className={p.bookingPath ? "btn btn-secondary" : "btn"} href={phoneHref(p.phoneVia, p.phone)}>
              {p.phoneVia === "text" ? "Text" : "Call"} {p.phone}
            </a>
          )}
          {tel && p.phoneVia === "both" && (
            <a className="btn btn-secondary" href={phoneHref("text", p.phone)}>
              Text {p.phone}
            </a>
          )}
          {p.address && (
            <a className="btn btn-secondary" href={mapLink(p.address)} target="_blank" rel="noopener noreferrer">
              Directions<span className="visually-hidden"> (opens a map)</span>
            </a>
          )}
          {p.joinPath && (
            <a className="btn btn-secondary" href={p.joinPath}>
              Become a member
            </a>
          )}
          {p.portalPath && (
            <a className="btn btn-secondary" href={p.portalPath}>
              Client sign-in
            </a>
          )}
        </div>
      </header>

      {p.about && (
        <section className="card stack" aria-labelledby="biz-about">
          <h2 id="biz-about">About us</h2>
          <p className="pre-line" style={{ margin: 0 }}>
            {p.about}
          </p>
        </section>
      )}

      {p.services.length > 0 && (
        <section className="card stack" aria-labelledby="biz-services">
          <h2 id="biz-services">Services{p.services.some((s) => s.priceCents !== null) ? " and prices" : ""}</h2>
          <ul className="biz-services">
            {p.services.map((s) => (
              <li key={s.name}>
                <span>
                  <strong>{s.name}</strong>
                  <span className="hint"> · {s.durationMinutes} min</span>
                </span>
                {s.priceCents !== null && s.priceCents > 0 && <span className="biz-price">{formatCents(s.priceCents)}</span>}
              </li>
            ))}
          </ul>
          {p.bookingPath && (
            <div>
              <a className="btn" href={ad ? `${p.bookingPath}?ad=${ad}` : p.bookingPath}>
                See open times
              </a>
            </div>
          )}
        </section>
      )}

      {(p.hours || p.hoursText) && (
        <section className="card stack" aria-labelledby="biz-hours">
          <h2 id="biz-hours">Hours</h2>
          {p.hoursText ? (
            <p className="pre-line" style={{ margin: 0 }}>
              {p.hoursText}
            </p>
          ) : (
            <dl className="totals">
              {p.hours!.map((h) => (
                <div key={h.day} style={{ display: "contents" }}>
                  <dt>{h.day}</dt>
                  <dd>{h.text}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}

      {p.cancelPolicy?.length ? (
        <div className="card">
          <CancelPolicy lines={p.cancelPolicy} />
        </div>
      ) : null}

      {(p.address || p.phone || p.email || links.length > 0) && (
        <section className="card stack" aria-labelledby="biz-contact">
          <h2 id="biz-contact">Find us</h2>
          {p.address && (
            <p className="pre-line" style={{ margin: 0 }}>
              {p.address}
            </p>
          )}
          {(p.phone || p.email) && (
            <p style={{ margin: 0 }}>
              {p.phone && tel && (
                <a href={phoneHref(p.phoneVia, p.phone)}>
                  {p.phoneVia === "text" ? `Text ${p.phone}` : p.phone}
                </a>
              )}
              {p.phone && p.email && <br />}
              {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
            </p>
          )}
          {links.length > 0 && (
            <ul className="biz-links">
              {links.map(([label, url]) => (
                <li key={label}>
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {label}
                    <span className="visually-hidden"> (opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {p.reviewUrl && (
        <section className="card stack" aria-labelledby="biz-review">
          <h2 id="biz-review">Enjoyed your visit?</h2>
          <div>
            <a className="btn btn-secondary" href={p.reviewUrl} target="_blank" rel="noopener noreferrer">
              Leave us a review<span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          </div>
        </section>
      )}

      <PoweredBy />
    </main>
  );
}
