import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { DAY_NAMES, minuteToTime, timeToMinute } from "../lib/dates";
import { door, type DoorSettings as Settings, type KisiLock } from "../lib/memberships";
import { Alert } from "./Alert";
import { Field } from "./Field";

type Message = { kind: "success" | "error"; text: string } | null;
type DayDraft = { open: boolean; from: string; to: string };

const RADII = [
  { m: 15, label: "About 50 feet" },
  { m: 30, label: "About 100 feet" },
  { m: 46, label: "About 150 feet" },
  { m: 90, label: "About 300 feet" },
  { m: 150, label: "About 500 feet" },
];
const defaultDay = (): DayDraft => ({ open: true, from: "05:00", to: "23:00" });

/**
 * Membership settings, "Door": opening the door from a phone through the business's own
 * Kisi account. The owner connects Kisi (an API key), chooses the door, sets where it is
 * and its hours, and lets members open it from their own page.
 */
export function DoorSettings({ businessId }: { businessId: string }) {
  const [s, setS] = useState<Settings | null>(null);
  const [locks, setLocks] = useState<KisiLock[]>([]);
  const [apiKey, setApiKey] = useState("");
  const [lockId, setLockId] = useState("");
  const [place, setPlace] = useState<{ lat: number; lng: number } | null>(null);
  const [radius, setRadius] = useState(46);
  const [allDay, setAllDay] = useState(true);
  const [days, setDays] = useState<DayDraft[]>(() => DAY_NAMES.map(defaultDay));
  const [membersOn, setMembersOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  const take = useCallback((v: Settings) => {
    setS(v);
    setLockId(v.lockId ?? "");
    setPlace(v.lat !== null && v.lng !== null ? { lat: v.lat, lng: v.lng } : null);
    setRadius(v.radiusMeters);
    setAllDay(v.hours === null);
    if (v.hours) setDays(v.hours.map((d) => (d ? { open: true, from: minuteToTime(d.open), to: d.close === 1440 ? "00:00" : minuteToTime(d.close) } : { ...defaultDay(), open: false })));
    setMembersOn(v.membersOn);
  }, []);

  useEffect(() => {
    door
      .settings(businessId)
      .then((v) => {
        take(v);
        if (v.connected) door.locks(businessId).then((r) => setLocks(r.locks)).catch(() => setLocks([]));
      })
      .catch(() => setS(null));
  }, [businessId, take]);
  if (!s) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Something went wrong. Try again." });
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(async () => {
      const r = await door.connect(businessId, apiKey.trim());
      setApiKey("");
      setLocks(r.locks);
      take(r);
      setMessage({ kind: "success", text: r.locks.length === 1 ? `Kisi is connected. Your door: ${r.locks[0]!.name}.` : `Kisi is connected. Choose which door to open.` });
    });
  const disconnect = () =>
    run(async () => {
      take(await door.disconnect(businessId));
      setLocks([]);
      setMessage({ kind: "success", text: "Kisi is disconnected. Members can't open the door from the app." });
    });

  const usePhoneHere = () => {
    if (!navigator.geolocation) return setMessage({ kind: "error", text: "This device can't share its location. Try from your phone." });
    setBusy(true);
    setMessage(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setPlace({ lat: Number(p.coords.latitude.toFixed(6)), lng: Number(p.coords.longitude.toFixed(6)) });
        setBusy(false);
        setMessage({ kind: "success", text: "Got the door's place. Save to keep it." });
      },
      () => {
        setBusy(false);
        setMessage({ kind: "error", text: "Couldn't get your location. Allow this page to use it, stand at the door, and try again." });
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  const save = () =>
    run(async () => {
      let hours: Array<{ open: number; close: number } | null> | null = null;
      if (!allDay) {
        hours = [];
        for (const [i, d] of days.entries()) {
          if (!d.open) {
            hours.push(null);
            continue;
          }
          const open = timeToMinute(d.from);
          const closeRaw = timeToMinute(d.to);
          if (open === null || closeRaw === null) throw new ApiError(400, "invalid_input", `Enter both times for ${DAY_NAMES[i]}.`);
          hours.push({ open, close: closeRaw === 0 ? 1440 : closeRaw });
        }
      }
      const lock = locks.find((l) => l.id === lockId);
      const v = await door.save(businessId, {
        lockId: lockId || null, lockName: lock?.name ?? (lockId === s.lockId ? s.lockName : null), lat: place?.lat ?? null, lng: place?.lng ?? null, radiusMeters: radius, hours, membersOn,
      });
      take(v);
      setMessage({ kind: "success", text: v.membersOn ? "Door settings saved. Members can open the door from their page." : "Door settings saved." });
    });

  const test = () =>
    run(async () => {
      await door.test(businessId);
      setMessage({ kind: "success", text: "The door opened." });
    });

  const setDay = (i: number, change: Partial<DayDraft>) => setDays(days.map((d, j) => (j === i ? { ...d, ...change } : d)));

  return (
    <section className="card stack" aria-labelledby="ms-door">
      <h2 id="ms-door">Door</h2>
      <p className="hint" style={{ margin: 0 }}>
        Let members open the door with their phone, through your Kisi smart lock. They tap Open the door on their own page while they're at the door, within your door hours. Staff can also open it from the check-in screen.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {!s.connected ? (
        <div className="stack">
          <Field
            label="Kisi API key"
            hint="In Kisi, open your account's API keys, make a new key, and paste it here. It's kept encrypted."
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <div>
            <button type="button" className="btn" onClick={connect} disabled={busy || apiKey.trim().length < 10}>
              Connect Kisi
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <label htmlFor="door-lock">Door to open</label>
            <select id="door-lock" value={lockId} onChange={(e) => setLockId(e.target.value)}>
              <option value="">Choose a door</option>
              {s.lockId && !locks.some((l) => l.id === s.lockId) && <option value={s.lockId}>{s.lockName ?? "Your door"}</option>}
              {locks.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>

          <div className="stack">
            <p style={{ margin: 0 }}>
              <strong>Where the door is:</strong> {place ? "set." : "not set yet."}
            </p>
            <span className="hint">Stand at the door with your phone and tap the button. Members' phones must be this close to open it.</span>
            <div>
              <button type="button" className="btn btn-secondary" onClick={usePhoneHere} disabled={busy}>
                {place ? "Set it again from here" : "I'm at the door: use my location"}
              </button>
            </div>
            <div className="field">
              <label htmlFor="door-radius">How close members must be</label>
              <select id="door-radius" value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
                {RADII.map((r) => (
                  <option key={r.m} value={r.m}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <fieldset className="stack">
            <legend className="legend">Door hours</legend>
            <label className="choice">
              <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
              <span>
                <strong>Any time (24/7)</strong>
              </span>
            </label>
            {!allDay && (
              <ul className="plain-list stack" aria-label="Hours by day">
                {days.map((d, i) => (
                  <li key={DAY_NAMES[i]} className="stack" style={{ gap: "0.25rem" }}>
                    <label className="choice">
                      <input type="checkbox" checked={d.open} onChange={(e) => setDay(i, { open: e.target.checked })} />
                      <span>
                        <strong>{DAY_NAMES[i]}</strong>
                        {!d.open && <span className="hint">Closed</span>}
                      </span>
                    </label>
                    {d.open && (
                      <div className="row">
                        <Field label={`${DAY_NAMES[i]} opens`} type="time" step={300} value={d.from} onChange={(e) => setDay(i, { from: e.target.value })} />
                        <Field label={`${DAY_NAMES[i]} closes`} hint="12:00 AM is midnight." type="time" step={300} value={d.to} onChange={(e) => setDay(i, { to: e.target.value })} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <label className="choice">
            <input type="checkbox" checked={membersOn} onChange={(e) => setMembersOn(e.target.checked)} />
            <span>
              <strong>Members can open the door from their page</strong>
              <span className="hint">Only members in good standing (late payments within your extra days are fine), at the door, within the door hours. It counts as their check-in.</span>
            </span>
          </label>

          <div className="row">
            <button type="button" className="btn" onClick={save} disabled={busy}>
              Save door settings
            </button>
            <button type="button" className="btn btn-secondary" onClick={test} disabled={busy || !s.staffReady}>
              Try the door
            </button>
            <button type="button" className="btn btn-secondary" onClick={disconnect} disabled={busy}>
              Disconnect Kisi
            </button>
          </div>
          {s.needs.length > 0 && (
            <ul className="hint" aria-label="Still to do">
              {s.needs.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
