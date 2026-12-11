import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { formatMinute, openingsText } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { campaigns } from "../lib/campaigns";
import { addDays, longDate, todayIn } from "../lib/dates";
import { designs } from "../lib/designs";
import { waitlist, type Openings as OpeningsData } from "../lib/waitlist";

/**
 * Last-minute openings (owner, 2026-12-11): today's or tomorrow's open times, made into a social post (the
 * design studio) or an email to clients who get marketing emails (a campaign), each to look over before
 * it goes out. Times and service names with a "Book now" link to the booking page; no provider names.
 */
export function Openings() {
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const today = todayIn(business?.timezone);
  const tomorrow = addDays(today, 1);
  const date = search.get("date") === tomorrow ? tomorrow : today;
  const which = date === today ? "today" : "tomorrow";
  const [data, setData] = useState<OpeningsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canEmail = business?.permissions.includes("phi:read") ?? false;

  useEffect(() => {
    if (!business) return;
    setData(null);
    setError(null);
    waitlist
      .openings(business.id, date)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not find open times."));
  }, [business, date]);

  if (!business) return null;
  const withTimes = data?.services.filter((s) => s.times.length) ?? [];
  const text = openingsText(withTimes.map((s) => ({ service: s.name, times: s.times })));
  const bookingUrl = data?.bookingPath ? `${window.location.origin}${data.bookingPath}` : "";
  const name = business.name;

  async function makePost() {
    setBusy(true);
    setError(null);
    try {
      const r = await designs.create(business!.id, {
        kind: "now-booking",
        format: "post",
        theme: "brand",
        fields: { headline: `Openings ${which}!`, body: text, badge: which === "today" ? "Today" : "Tomorrow", cta: "Book now", contact: bookingUrl.replace(/^https?:\/\//, "").slice(0, 120), person: "", title: "", qr: true, qrUrl: bookingUrl },
      });
      navigate(`/marketing/designs/${r.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not make the post.");
      setBusy(false);
    }
  }

  async function makeEmail() {
    setBusy(true);
    setError(null);
    try {
      const r = await campaigns.create(business!.id, {
        subject: `Openings ${which} at ${name}`.slice(0, 120),
        body: `We have a few openings ${which}, ${longDate(date)}:\n\n${text}\n\nBook online before they're gone.`,
        buttonText: "Book now",
        buttonUrl: bookingUrl,
        audience: "all",
        audienceDays: 90,
      });
      navigate(`/marketing/campaigns/${r.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not make the email.");
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle>Last-minute openings</PageTitle>
      <p className="hint">Turn open times into a social post or an email to your clients, with a link to book. You look it over before it goes out.</p>
      <div className="segmented" role="group" aria-label="Which day">
        <button aria-pressed={date === today} onClick={() => setSearch({ date: today })}>
          Today
        </button>
        <button aria-pressed={date === tomorrow} onClick={() => setSearch({ date: tomorrow })}>
          Tomorrow
        </button>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Finding open times…</p>}
      {data?.bookingOff && (
        <Alert kind="info">
          Openings link to your online booking page. <Link to="/online-booking">Turn on online booking</Link> first.
        </Alert>
      )}
      {data && !data.bookingOff && (
        <section className="card stack" aria-labelledby="open-title">
          <h2 id="open-title">Open times {which}, {longDate(date)}</h2>
          {withTimes.length === 0 ? (
            <p>No open times {which}. Your online booking page is full, or no one is working.</p>
          ) : (
            <>
              <ul className="stack" style={{ gap: "0.5rem", paddingLeft: "1.25rem", margin: 0 }}>
                {withTimes.map((s) => (
                  <li key={s.id}>
                    <strong>{s.name}</strong>: {s.times.map(formatMinute).join(", ")}
                  </li>
                ))}
              </ul>
              <p className="hint">Provider names are left off. Times already booked by then are simply gone from your booking page.</p>
              <div className="row">
                <button className="btn" type="button" onClick={makePost} disabled={busy}>
                  Make a social post
                </button>
                {canEmail && (
                  <button className="btn btn-secondary" type="button" onClick={makeEmail} disabled={busy}>
                    Email your clients
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
