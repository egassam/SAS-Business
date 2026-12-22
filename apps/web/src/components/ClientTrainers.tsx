import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError } from "../lib/api";
import { fitness, type Trainers } from "../lib/workouts";
import { Alert } from "./Alert";

/** On a client's page: their trainers, who see their workouts and hear when something hurts. */
export function ClientTrainers({ businessId, clientId, clientName }: { businessId: string; clientId: string; clientName: string }) {
  const [data, setData] = useState<Trainers | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => fitness.trainers(businessId, clientId).then(setData).catch(() => setData(null)), [businessId, clientId]);
  useEffect(() => void load(), [load]);
  if (!data?.on) return null;
  const first = clientName.split(" ")[0];
  const people = data.canChooseAnyone ? data.people : data.people.filter((p) => p.isYou || p.trainer);
  async function change(userId: string, on: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const before = data!;
    const name = before.people.find((p) => p.userId === userId)!.name;
    const next = before.people.map((p) => (p.userId === userId ? { ...p, trainer: on } : p));
    setData({ ...before, people: next });
    try {
      await fitness.setTrainers(businessId, clientId, next.filter((p) => p.trainer).map((p) => p.userId));
      await load();
      setMessage({ kind: "success", text: on ? `${name} is now ${first}'s trainer.` : `${name} isn't ${first}'s trainer any more.` });
    } catch (err) {
      setData(before);
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    } finally {
      setBusy(false);
    }
  }
  async function changeMinor(minor: boolean) {
    if (minor && !window.confirm(`Mark ${first} as under 18? Any body measurements and progress photos of ${first} are deleted for good.`)) return;
    setMessage(null);
    setData((d) => d && { ...d, minor });
    try {
      await fitness.setMinor(businessId, clientId, minor);
      await load();
      setMessage({ kind: "success", text: minor ? `${first} is marked as under 18.` : `${first} is no longer marked as under 18.` });
    } catch (err) {
      setData((d) => d && { ...d, minor: !minor });
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    }
  }
  return (
    <section className="card stack" aria-labelledby="trainers-title">
      <h2 id="trainers-title" style={{ margin: 0 }}>Trainers</h2>
      <p className="hint" style={{ margin: 0 }}>
        A trainer sees {first}'s workouts and is told when an exercise hurts. {first} can log workouts even without a membership, and needs an email address here to sign in.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <fieldset>
        <legend className="legend">{first}'s trainers</legend>
        <div className="choice-list compact-list">
          {people.map((p) => (
            <label key={p.userId} className="choice compact">
              <input type="checkbox" checked={p.trainer} disabled={!data.canChooseAnyone && !p.isYou} onChange={(e) => void change(p.userId, e.target.checked)} />
              <span>{p.isYou ? `${p.name} (you)` : p.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="choice">
        <input type="checkbox" checked={data.minor} onChange={(e) => void changeMinor(e.target.checked)} />
        <span>
          <strong>{first} is under 18</strong>
          <span className="hint">Workouts and programs work. Body measurements and progress photos are off.</span>
        </span>
      </label>
      {data.canSeeWorkouts && (
        <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to={`/workouts/people/${clientId}`}>
          See {first}'s workouts
        </Link>
      )}
    </section>
  );
}
