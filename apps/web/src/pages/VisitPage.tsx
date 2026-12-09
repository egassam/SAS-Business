import { useEffect, useRef, useState } from "react";
import { formatMinute, reachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { CancelPolicy } from "../components/CancelPolicy";
import { Field } from "../components/Field";
import { PoweredBy } from "../components/SasLogo";
import { PortalReturn } from "../components/PortalReturn";
import { api, ApiError, type BrandPalette } from "../lib/api";
import { addDays, longDate } from "../lib/dates";

interface VisitInfo {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  staffName: string;
  canChange: boolean;
  canReschedule: boolean;
  today: string;
  daysAhead: number;
  cancelPolicy?: string[];
}

type Done = { kind: "cancelled"; date: string; minute: number } | { kind: "moved"; date: string; minute: number };

const shortDay = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/**
 * The page a client opens from the link in their confirmation or reminder email to
 * cancel or move one visit, up to 24 hours before it. No sign-in: the token after
 * "#" is the key, and it is sent only in request bodies.
 */
export function VisitPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [info, setInfo] = useState<VisitInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "cancel" | "move">("view");
  const [date, setDate] = useState("");
  const [times, setTimes] = useState<number[] | null>(null);
  const [minute, setMinute] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const focusRef = useRef<HTMLHeadingElement>(null);

  // Opening another email's link in the same tab only changes the part after "#": start over with it.
  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    return () => window.removeEventListener("hashchange", reload);
  }, []);

  useEffect(() => {
    document.title = "Your appointment";
    if (!token) {
      setLoadError("This link is not complete. Please open it again from your email.");
      return;
    }
    api<VisitInfo>("/api/visit/open", { body: { token } })
      .then((r) => {
        setInfo(r);
        setDate(r.date);
        document.title = `Your appointment with ${r.business}`;
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "This link no longer works."));
  }, [token]);

  useEffect(() => {
    if (mode !== "move" || !date) return;
    setTimes(null);
    setMinute(null);
    api<{ times: number[] }>("/api/visit/slots", { body: { token, date } })
      .then((r) => setTimes(r.times))
      .catch((e) => {
        setTimes([]);
        if (e instanceof ApiError && e.code === "too_late") setError(e.message);
      });
  }, [mode, date, token]);

  // Move focus to what just opened or finished, so screen readers and keyboards follow.
  useEffect(() => {
    focusRef.current?.focus();
    if (mode === "cancel") focusRef.current?.scrollIntoView({ block: "center" });
  }, [mode, done]);

  function finished(d: Done) {
    // The link is used up; take it out of the address bar and history.
    history.replaceState(null, "", window.location.pathname);
    setDone(d);
  }

  async function cancel() {
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ date: string; startMinute: number }>("/api/visit/cancel", { body: { token } });
      finished({ kind: "cancelled", date: r.date, minute: r.startMinute });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function move() {
    if (minute === null) return;
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ date: string; startMinute: number }>("/api/visit/move", { body: { token, date, startMinute: minute } });
      finished({ kind: "moved", date: r.date, minute: r.startMinute });
    } catch (err) {
      if (err instanceof ApiError && err.code === "slot_taken") {
        setMinute(null);
        const r = await api<{ times: number[] }>("/api/visit/slots", { body: { token, date } }).catch(() => ({ times: [] }));
        setTimes(r.times);
      }
      setError(err instanceof ApiError ? err.message : "That did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <main className="booking stack" id="main">
        <h1>Your appointment</h1>
        <Alert kind="error">{loadError}</Alert>
        <PortalReturn />
        <PoweredBy />
      </main>
    );
  }
  if (!info) {
    return (
      <main className="booking" id="main">
        <p role="status">Loading…</p>
      </main>
    );
  }

  const when = `${longDate(info.date)} at ${formatMinute(info.startMinute)}`;
  const call = info.phone ? `please ${reachBy(info.phoneVia, info.phone)}` : "please contact us";
  const days = Array.from({ length: Math.min(14, info.daysAhead + 1) }, (_, i) => addDays(info.today, i));

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>Your appointment with {info.business}</h1>
      </header>

      {done ? (
        <section className="card stack" aria-labelledby="done-title">
          <h2 id="done-title" ref={focusRef} tabIndex={-1}>
            {done.kind === "cancelled" ? "Your appointment is cancelled" : "Your appointment is changed"}
          </h2>
          {done.kind === "cancelled" ? (
            <p>
              Your appointment on <strong>{`${longDate(done.date)} at ${formatMinute(done.minute)}`}</strong> is cancelled. To book again, {call}.
            </p>
          ) : (
            <p>
              Your appointment is now on <strong>{`${longDate(done.date)} at ${formatMinute(done.minute)}`}</strong> with {info.staffName}.
            </p>
          )}
          <p>We sent you an email about this change.</p>
        </section>
      ) : (
        <>
          <section className="card stack" aria-labelledby="visit-title">
            <h2 id="visit-title">{when}</h2>
            <p>
              {info.durationMinutes} minutes with {info.staffName}.
            </p>
            {!info.canChange && (
              <Alert kind="info">
                It is less than 24 hours before your appointment, so it can't be changed online. To cancel or change it, {call}.
              </Alert>
            )}
            {info.canChange && mode === "view" && (
              <div className="row">
                <button className="btn" type="button" onClick={() => { setError(null); setMode("move"); }}>
                  Change the time
                </button>
                <button className="btn btn-secondary" type="button" onClick={() => { setError(null); setMode("cancel"); }}>
                  Cancel this appointment
                </button>
              </div>
            )}
          </section>

          <div className="card">
            <CancelPolicy lines={info.cancelPolicy} />
          </div>

          {error && <Alert kind="error">{error}</Alert>}

          {info.canChange && mode === "cancel" && (
            <section className="card stack" aria-labelledby="cancel-title">
              <h2 id="cancel-title" ref={focusRef} tabIndex={-1}>
                Cancel your appointment on {when}?
              </h2>
              <div className="row">
                <button className="btn btn-danger" type="button" onClick={cancel} disabled={busy}>
                  {busy ? "Cancelling…" : "Yes, cancel it"}
                </button>
                <button className="btn btn-secondary" type="button" onClick={() => setMode("view")} disabled={busy}>
                  Keep my appointment
                </button>
              </div>
            </section>
          )}

          {info.canChange && mode === "move" && (
            <section className="stack" aria-labelledby="move-title">
              <h2 id="move-title" ref={focusRef} tabIndex={-1}>
                Choose a new time
              </h2>
              {!info.canReschedule ? (
                <p>To change the time, {call}.</p>
              ) : (
                <>
                  <fieldset className="card stack">
                    <legend className="legend">1. Choose a day</legend>
                    <div className="day-grid">
                      {days.map((d) => (
                        <label key={d} className="choice compact">
                          <input type="radio" name="day" checked={date === d} onChange={() => setDate(d)} />
                          <span>{d === info.today ? "Today" : shortDay(d)}</span>
                        </label>
                      ))}
                    </div>
                    <Field label="Or pick another date" type="date" min={info.today} max={addDays(info.today, info.daysAhead)} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
                  </fieldset>
                  <fieldset className="card stack">
                    <legend className="legend">2. Choose a time on {longDate(date)}</legend>
                    {times === null ? (
                      <p role="status">Finding open times…</p>
                    ) : times.length === 0 ? (
                      <p role="status">No open times this day. Please try another day.</p>
                    ) : (
                      <div className="time-grid">
                        {times.map((t) => (
                          <label key={t} className="choice compact">
                            <input type="radio" name="time" checked={minute === t} onChange={() => setMinute(t)} />
                            <span>{formatMinute(t)}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </fieldset>
                  <button className="btn btn-block" type="button" onClick={move} disabled={busy || minute === null}>
                    {busy ? "Changing…" : minute === null ? "Choose a time first" : `Move to ${shortDay(date)} at ${formatMinute(minute)}`}
                  </button>
                </>
              )}
              <button className="btn btn-secondary" type="button" onClick={() => setMode("view")} disabled={busy}>
                Keep my current time
              </button>
            </section>
          )}
        </>
      )}
      <PortalReturn />
      <PoweredBy />
    </main>
  );
}
