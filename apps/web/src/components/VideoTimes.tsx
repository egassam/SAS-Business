import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatMinute } from "@sas/core";
import { ApiError } from "../lib/api";
import { DAY_NAMES, timeToMinute } from "../lib/dates";
import { fitness, type VideoTime } from "../lib/workouts";
import { Alert } from "./Alert";
import { Field } from "./Field";

const LENGTHS = [15, 30, 45, 60, 90, 120];

/** Time set aside each week to answer form-check videos (owner, 2026-12-23). Shown only when workouts and videos are on. */
export function VideoTimes({ businessId, userId }: { businessId: string; userId: string }) {
  const [times, setTimes] = useState<VideoTime[] | null>(null);
  const [weekday, setWeekday] = useState(1);
  const [start, setStart] = useState("12:00");
  const [minutes, setMinutes] = useState(30);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!(await fitness.waiting(businessId)).videosOn) return null;
    return (await fitness.videoTimes(businessId, userId)).times;
  }, [businessId, userId]);
  useEffect(() => {
    let current = true;
    setTimes(null);
    setMessage(null);
    // Someone who doesn't train anyone (front desk, a bookkeeper) has none.
    load().then((t) => current && setTimes(t)).catch(() => undefined);
    return () => {
      current = false;
    };
  }, [load]);
  if (!times) return null;

  async function run(work: () => Promise<unknown>, text: string) {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      setTimes(await load());
      setMessage({ kind: "success", text });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }
  function add(e: FormEvent) {
    e.preventDefault();
    const at = timeToMinute(start);
    if (at === null) return setMessage({ kind: "error", text: "Choose a start time." });
    void run(() => fitness.addVideoTime(businessId, userId, { weekday, startMinute: at, durationMinutes: minutes }), "Added. It's on the schedule every week.");
  }
  return (
    <section className="card stack" aria-labelledby="video-times-title">
      <h2 id="video-times-title">Time to answer videos</h2>
      <p className="hint">Shows on the schedule every week. Clients can't book it online, and you're warned before booking over it.</p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {times.length === 0 ? (
        <p className="muted">None set aside.</p>
      ) : (
        <ul className="visit-list">
          {times.map((t) => {
            const when = `${DAY_NAMES[t.weekday]}s, ${formatMinute(t.startMinute)} – ${formatMinute(t.startMinute + t.durationMinutes)}`;
            return (
              <li key={t.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>{when}</span>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(() => fitness.removeVideoTime(businessId, userId, t.id), "Removed.")}>
                  Remove<span className="visually-hidden"> {when}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form className="stack" onSubmit={add} noValidate aria-label="Set aside time to answer videos">
        <div className="field">
          <label htmlFor="video-day">Day of the week</label>
          <select id="video-day" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
            {DAY_NAMES.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </div>
        <Field label="Starts at" type="time" step={300} value={start} onChange={(e) => setStart(e.target.value)} />
        <div className="field">
          <label htmlFor="video-length">How long</label>
          <select id="video-length" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {LENGTHS.map((n) => <option key={n} value={n}>{n} minutes</option>)}
          </select>
        </div>
        <button className="btn" type="submit" disabled={busy}>Set aside this time</button>
      </form>
    </section>
  );
}
