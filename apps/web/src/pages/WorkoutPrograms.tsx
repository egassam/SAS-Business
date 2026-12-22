import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { fitness, type SavedProgram } from "../lib/workouts";

/** The programs the business made or added. */
export function WorkoutPrograms() {
  const { business } = useCurrentBusiness();
  const [programs, setPrograms] = useState<SavedProgram[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const id = business?.id;
  const load = useCallback(() => (id ? fitness.programs(id).then((r) => setPrograms(r.programs)) : Promise.resolve()), [id]);
  useEffect(() => {
    load().catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the programs." }));
  }, [load]);
  if (!business) return null;
  async function addReady() {
    try {
      const { added } = await fitness.addStarterPrograms(business!.id);
      await load();
      setMessage({ kind: "success", text: added ? `${added} ready-made programs added. Members can choose them; change that on each one.` : "The ready-made programs were already added." });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "That didn't work. Try again." });
    }
  }
  return (
    <div className="stack">
      <PageTitle>Workout programs</PageTitle>
      <p style={{ margin: 0 }}><Link to="/workouts">Back to workouts</Link></p>
      <p style={{ margin: 0 }}>Make a program once, then give it to clients from their workouts page. Each gets their own copy, so you can change it just for them.</p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="row">
        <Link className="btn" to="/workouts/programs/new">Make a program</Link>
        <button className="btn btn-secondary" type="button" onClick={() => void addReady()}>Add the ready-made programs</button>
      </div>
      {!programs ? (
        !message && <p role="status">Loading…</p>
      ) : programs.length === 0 ? (
        <p className="muted">No programs yet.</p>
      ) : (
        <ul className="visit-list">
          {programs.map((p) => (
            <li key={p.id} className="stack" style={{ gap: "0.25rem" }}>
              <Link to={`/workouts/programs/${p.id}`}>{p.name}</Link>
              <span className="muted">
                {p.days.length} {p.days.length === 1 ? "day" : "days"}{p.forMembers ? " · members can choose it" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
