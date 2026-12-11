import { useState } from "react";
import { ApiError } from "../lib/api";
import { memberPage, type MemberView } from "../lib/memberships";
import { Alert } from "./Alert";

type Message = { kind: "success" | "error"; text: string } | null;

/** The phone's location, asked once per tap (never kept: only checked on the server). */
function whereAmI(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("unsupported"));
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 });
  });
}

/**
 * The member's page: "Open the door" (a Kisi lock). The phone must be at the door, within
 * the door hours. On a family plan, they choose who is coming in (it counts as their check-in).
 */
export function MemberDoor({ token, view }: { token: string; view: MemberView }) {
  const [who, setWho] = useState(view.people.length === 1 ? view.people[0]!.id : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  if (!view.door) return null;

  async function open() {
    if (!who) return setMessage({ kind: "error", text: "Choose who is coming in." });
    setBusy(true);
    setMessage(null);
    let pos: GeolocationPosition;
    try {
      pos = await whereAmI();
    } catch (err) {
      setBusy(false);
      const denied = (err as GeolocationPositionError)?.code === 1;
      return setMessage({
        kind: "error",
        text: denied
          ? "To open the door, allow this page to use your location (in your browser's settings), then try again. It's only used to check you're at the door."
          : "Couldn't find where you are. Make sure location is on, then try again.",
      });
    }
    try {
      const r = await memberPage.door(token, { memberId: who, lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
      const name = view.people.find((p) => p.id === who)?.name;
      setMessage({ kind: "success", text: r.checkedIn ? `The door is open. Welcome in${name ? `, ${name}` : ""}! You're checked in for today.` : "The door is open." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The door didn't open. Try again, or ask the front desk." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="mp-door">
      <h2 id="mp-door">Open the door</h2>
      <p className="hint" style={{ margin: 0 }}>
        {view.door.hoursToday} You need to be at the door. Your phone's location is checked each time and never saved.
      </p>
      {view.people.length > 1 && (
        <fieldset className="stack">
          <legend className="legend">Who is coming in?</legend>
          {view.people.map((p) => (
            <label key={p.id} className="choice">
              <input type="radio" name="door-who" value={p.id} checked={who === p.id} onChange={() => setWho(p.id)} />
              <span>{p.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <button type="button" className="btn btn-block" onClick={open} disabled={busy}>
        {busy ? "Opening…" : "Open the door"}
      </button>
    </section>
  );
}
