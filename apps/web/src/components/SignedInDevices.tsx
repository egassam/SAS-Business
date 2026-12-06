import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { Alert } from "./Alert";

interface DeviceSession {
  id: string;
  device: string;
  ip: string | null;
  signedInAt: string;
  lastActiveAt: string;
  current: boolean;
  locked: boolean;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Account and security: every place this person is signed in (this device first),
 * with a button to sign out any other one, or all of them at once. Useful when a
 * phone is lost or someone else used your account.
 */
export function SignedInDevices() {
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    api<{ sessions: DeviceSession[] }>("/api/auth/sessions")
      .then((r) => setSessions(r.sessions))
      .catch(() => setMessage({ kind: "error", text: "Could not load your signed-in devices." }));
  }, []);
  useEffect(load, [load]);

  async function signOut(s: DeviceSession) {
    setMessage(null);
    try {
      await api(`/api/auth/sessions/${s.id}`, { method: "DELETE" });
      setMessage({ kind: "success", text: `Signed out of ${s.device}.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That did not work. Try again." });
    }
    load();
  }

  async function signOutOthers() {
    setMessage(null);
    try {
      const r = await api<{ signedOut: number }>("/api/auth/sessions/sign-out-others", { body: {} });
      setMessage({ kind: "success", text: r.signedOut === 1 ? "Signed out of 1 other device." : `Signed out of ${r.signedOut} other devices.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That did not work. Try again." });
    }
    load();
  }

  const others = sessions?.filter((s) => !s.current) ?? [];

  return (
    <section className="card stack" aria-labelledby="devices-title">
      <h2 id="devices-title">Where you're signed in</h2>
      <p className="muted" style={{ margin: 0 }}>
        If you see a device you don't know, or lost a phone, sign it out here.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!sessions && !message && <p className="muted">Loading…</p>}
      {sessions && (
        <ul className="device-list" aria-label="Signed-in devices">
          {sessions.map((s) => (
            <li key={s.id} className="row" style={{ justifyContent: "space-between" }}>
              <span>
                <strong>{s.device}</strong>
                {s.current && <> <span className="badge badge-done">This device</span></>}
                {s.locked && <> <span className="badge">Locked by PIN</span></>}
                <br />
                <span className="hint">
                  Signed in {when(s.signedInAt)}
                  {!s.current && ` · last used ${when(s.lastActiveAt)}`}
                  {s.ip && ` · from ${s.ip}`}
                </span>
              </span>
              {!s.current && (
                <button className="btn btn-secondary" onClick={() => signOut(s)}>
                  Sign out<span className="visually-hidden"> of {s.device}, signed in {when(s.signedInAt)}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {sessions && others.length === 0 && <p className="muted" style={{ margin: 0 }}>You're not signed in anywhere else.</p>}
      {others.length > 1 && (
        <button className="btn btn-secondary" onClick={signOutOthers}>
          Sign out of all other devices
        </button>
      )}
    </section>
  );
}
