import { useCallback, useEffect, useState, type FormEvent } from "react";
import { FEED_DETAIL_LABELS, FEED_DETAILS, type FeedDetail } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

/**
 * Calendar sync (owner, 2026-12-10), both ways through calendar addresses:
 * out, your appointments in Google, Apple or Outlook calendar (just "Appointment" unless the owner
 * confirms a BAA); in, events from your own calendar block those times from online booking.
 */

interface Feed {
  id: string;
  scope: "mine" | "business";
  detail: FeedDetail;
  createdAt: string;
  lastReadAt: string | null;
}
interface Link {
  id: string;
  label: string;
  createdAt: string;
  checkedAt: string | null;
  okAt: string | null;
  error: string | null;
  busyCount: number;
}
interface State {
  feeds: Feed[];
  links: Link[];
  canMine: boolean;
  canBusiness: boolean;
  canChooseDetail: boolean;
  canAddBusy: boolean;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not yet");

export function CalendarSync() {
  const { business } = useCurrentBusiness();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = business ? `/api/businesses/${business.id}/calendar-sync` : "";
  const load = useCallback(() => {
    if (!base) return;
    api<State>(base)
      .then(setState)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load calendar sync."));
  }, [base]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <PageTitle sub="See your appointments in Google, Apple or Outlook calendar, and keep clients from booking over your own plans.">Calendar sync</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!state && !error && <p role="status">Loading…</p>}
      {state && (
        <>
          {state.canMine && <FeedCard base={base} scope="mine" feed={state.feeds.find((f) => f.scope === "mine") ?? null} canChooseDetail={state.canChooseDetail} onChange={load} />}
          {state.canBusiness && <FeedCard base={base} scope="business" feed={state.feeds.find((f) => f.scope === "business") ?? null} canChooseDetail={state.canChooseDetail} onChange={load} />}
          {state.canAddBusy && <BusyCard base={base} links={state.links} onChange={load} />}
        </>
      )}
    </div>
  );
}

// ---- Out: appointments in your calendar ---------------------------------------------------------

function FeedCard({ base, scope, feed, canChooseDetail, onChange }: { base: string; scope: "mine" | "business"; feed: Feed | null; canChooseDetail: boolean; onChange: () => void }) {
  const p = `feed-${scope}`;
  const [url, setUrl] = useState<string | null>(null);
  const [detail, setDetail] = useState<FeedDetail>(feed?.detail ?? "none");
  const [baa, setBaa] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDetail(feed?.detail ?? "none"), [feed?.detail]);

  async function make() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ id: string; url: string }>(`${base}/feeds`, { body: { scope, detail, ...(detail !== "none" ? { baaConfirmed: baa } : {}) } });
      setUrl(r.url);
      setMessage({ kind: "success", text: feed ? "New address made. The old one has stopped working: add this one to your calendar instead." : "Your calendar address is ready. Add it to your calendar below." });
      onChange();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not make the address." });
    } finally {
      setBusy(false);
    }
  }
  async function saveDetail(e: FormEvent) {
    e.preventDefault();
    if (!feed) return;
    setMessage(null);
    try {
      await api(`${base}/feeds/${feed.id}`, { method: "PUT", body: { detail, ...(detail !== "none" ? { baaConfirmed: baa } : {}) } });
      setMessage({ kind: "success", text: "Saved. Your calendar shows the change the next time it checks (Apple: within an hour; Google: can take several hours)." });
      onChange();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  async function stop() {
    if (!feed) return;
    setMessage(null);
    try {
      await api(`${base}/feeds/${feed.id}`, { method: "DELETE" });
      setUrl(null);
      setMessage({ kind: "success", text: "Stopped. The address no longer works; you can remove the calendar from your phone too." });
      onChange();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not stop it." });
    }
  }
  async function copy() {
    if (!url) return;
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopied(true);
  }

  const webcal = url?.replace(/^https?:/, "webcal:");
  const title = scope === "mine" ? "My appointments in my calendar" : "Everyone's appointments in my calendar";
  const detailChoice = canChooseDetail && (
    <fieldset className="stack">
      <legend className="legend">What appointments show in the outside calendar</legend>
      {FEED_DETAILS.map((d) => (
        <label className="choice" key={d}>
          <input type="radio" name={`${p}-detail`} value={d} checked={detail === d} onChange={() => setDetail(d)} />
          <span>{FEED_DETAIL_LABELS[d]}</span>
        </label>
      ))}
      {detail !== "none" && (
        <label className="choice">
          <input type="checkbox" checked={baa} onChange={(e) => setBaa(e.target.checked)} />
          <span>
            I confirm a signed business associate agreement (BAA) covers the calendar this goes to, such as a paid Google Workspace account with Google&rsquo;s BAA.
            <span className="hint">Client names and initials are health information. Free Google, Apple iCloud and Outlook.com calendars have no BAA: keep &ldquo;Appointment&rdquo; for those.</span>
          </span>
        </label>
      )}
    </fieldset>
  );

  return (
    <section className="card stack" aria-labelledby={`${p}-title`}>
      <h2 id={`${p}-title`}>{title}</h2>
      <p className="hint" style={{ margin: 0 }}>
        {scope === "mine" ? "Your appointments show up in your phone's calendar and stay up to date." : "Every provider's appointments, with who they're with, in one calendar."} Events say
        &ldquo;Appointment&rdquo;{scope === "business" ? " and the provider's first name" : ""}; tap one to open it here.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {feed && !url && (
        <p style={{ margin: 0 }}>
          On since {when(feed.createdAt)}. Last checked by your calendar: {when(feed.lastReadAt)}.
        </p>
      )}
      {url && webcal && (
        <div className="stack">
          <div className="field">
            <label htmlFor={`${p}-url`}>Your private calendar address</label>
            <input id={`${p}-url`} readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-describedby={`${p}-url-hint`} />
            <span className="hint" id={`${p}-url-hint`}>
              Anyone with this address can see these appointment times. Keep it private; make a new one if it gets out.
            </span>
          </div>
          <button className="btn btn-secondary" type="button" onClick={copy}>
            {copied ? "Copied" : "Copy address"}
          </button>
          <p className="legend" style={{ margin: 0 }}>Add it to your calendar</p>
          <a className="btn btn-block" href={webcal}>
            Apple Calendar (iPhone, iPad, Mac)
          </a>
          <a className="btn btn-block" href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`} target="_blank" rel="noreferrer">
            Google Calendar<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          <a className="btn btn-block" href={`https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=${encodeURIComponent(title)}`} target="_blank" rel="noreferrer">
            Outlook<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          <p className="hint" style={{ margin: 0 }}>
            On an Android phone: add it in Google Calendar on a computer (the button above), and it shows on the phone. Calendars check for changes on their own: Apple within the hour, Google can take
            several hours.
          </p>
        </div>
      )}
      {!feed && !url && detailChoice}
      {!feed && !url && (
        <button className="btn btn-block" type="button" onClick={make} disabled={busy || (detail !== "none" && !baa)}>
          {busy ? "Making…" : "Get my calendar address"}
        </button>
      )}
      {feed && (
        <>
          {canChooseDetail && (
            <form className="stack" onSubmit={saveDetail}>
              {detailChoice}
              <button className="btn btn-secondary" type="submit" disabled={detail === feed.detail || (detail !== "none" && !baa)} style={{ alignSelf: "flex-start" }}>
                Save what shows
              </button>
            </form>
          )}
          <div className="row">
            <button className="btn btn-secondary" type="button" onClick={make} disabled={busy}>
              Make a new address
            </button>
            <button className="btn btn-secondary" type="button" onClick={stop}>
              Stop syncing
            </button>
          </div>
          {!url && <p className="hint" style={{ margin: 0 }}>For privacy the address is shown only once. Lost it? Make a new address (the old one stops working).</p>}
        </>
      )}
    </section>
  );
}

// ---- In: your own calendar's busy times ---------------------------------------------------------

function BusyCard({ base, links, onChange }: { base: string; links: Link[]; onChange: () => void }) {
  const [url, setUrl] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    setFieldError(null);
    setMessage(null);
    if (!url.trim()) return setFieldError("Paste your calendar's secret address.");
    setBusy(true);
    try {
      const r = await api<{ label: string; busyCount: number; unreadable: number }>(`${base}/links`, { body: { url } });
      setUrl("");
      setMessage({
        kind: "success",
        text: `${r.label} added: ${r.busyCount} busy ${r.busyCount === 1 ? "time" : "times"} found.${r.unreadable ? ` ${r.unreadable} repeating ${r.unreadable === 1 ? "event uses" : "events use"} a pattern we can't read yet, so ${r.unreadable === 1 ? "it doesn't" : "they don't"} block anything.` : ""} We check it every 15 minutes.`,
      });
      onChange();
    } catch (err) {
      setFieldError(err instanceof ApiError ? err.message : "Could not add the calendar.");
    } finally {
      setBusy(false);
    }
  }
  async function refresh(l: Link) {
    setMessage(null);
    try {
      const r = await api<{ ok: boolean; busyCount: number; error: string | null }>(`${base}/links/${l.id}/refresh`, { body: {} });
      setMessage(r.ok ? { kind: "success", text: `${l.label} checked: ${r.busyCount} busy ${r.busyCount === 1 ? "time" : "times"}.` } : { kind: "error", text: r.error ?? "Could not read the calendar." });
      onChange();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not check the calendar." });
    }
  }
  async function remove(l: Link) {
    setMessage(null);
    try {
      await api(`${base}/links/${l.id}`, { method: "DELETE" });
      setMessage({ kind: "success", text: `${l.label} removed; its busy times are gone.` });
      onChange();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove it." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="busy-title">
      <h2 id="busy-title">Block times from my own calendar</h2>
      <p className="hint" style={{ margin: 0 }}>
        Events in your personal calendar (a dentist visit, kids&rsquo; games) block those times from online booking. When you or the front desk book over one, you&rsquo;re warned and can book anyway.
        Others see only &ldquo;Busy&rdquo;, never the event&rsquo;s name. All-day events and events marked &ldquo;free&rdquo; don&rsquo;t block anything; use Time off for days away.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {links.length > 0 && (
        <ul className="visit-list" aria-label="Your calendars">
          {links.map((l) => (
            <li key={l.id} className="card stack">
              <strong>{l.label}</strong>
              <span>
                {l.busyCount} busy {l.busyCount === 1 ? "time" : "times"} · last read {when(l.okAt)}
              </span>
              {l.error && <p className="error-text" style={{ margin: 0 }}>{l.error}</p>}
              <div className="row">
                <button className="btn btn-secondary" type="button" onClick={() => refresh(l)}>
                  Check {l.label} now
                </button>
                <button className="btn btn-secondary" type="button" onClick={() => remove(l)}>
                  Remove {l.label}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {links.length < 3 && (
        <form className="stack" onSubmit={add} noValidate>
          <div className="field">
            <label htmlFor="busy-url">Your calendar&rsquo;s secret address</label>
            <span className="hint" id="busy-url-hint">
              Starts with https:// or webcal://. It stays encrypted and is only used to read busy times.
            </span>
            <input
              id="busy-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={`busy-url-hint${fieldError ? " busy-url-error" : ""}`}
            />
            {fieldError && (
              <span className="error-text" id="busy-url-error" role="alert">
                {fieldError}
              </span>
            )}
          </div>
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Reading your calendar…" : "Add my calendar"}
          </button>
        </form>
      )}
      <details>
        <summary>Where to find your calendar&rsquo;s secret address</summary>
        <ul>
          <li>
            <strong>Google Calendar:</strong> on a computer, open Settings, choose your calendar under &ldquo;Settings for my calendars&rdquo;, then copy &ldquo;Secret address in iCal format&rdquo;.
          </li>
          <li>
            <strong>Apple iCloud:</strong> in the Calendar app, tap the info button next to the calendar, turn on &ldquo;Public Calendar&rdquo; and share the link (only busy times are read; the
            address is kept private here).
          </li>
          <li>
            <strong>Outlook:</strong> on outlook.com or Outlook on the web, Settings, Calendar, Shared calendars, Publish a calendar; choose &ldquo;Can view when I&rsquo;m busy&rdquo; and copy the ICS
            link.
          </li>
        </ul>
      </details>
    </section>
  );
}
