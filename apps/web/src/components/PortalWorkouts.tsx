import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { firstPerson } from "../lib/workouts";
import { Alert } from "./Alert";

interface Person {
  id: string;
  name: string;
  access: "full" | "look";
  next: { program: string; day: string; exercises: number; startedToday: boolean } | null;
  last: { day: string; exercises: string[] } | null;
  answers: number;
}

const some = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : new Intl.ListFormat("en-US").format(names));

/** Workouts in the client portal (owner, 2026-12-23): only for clients who can use them. Opens the workouts page with no second code. */
export function PortalWorkouts({ slug, signedOut }: { slug: string; signedOut: (err: unknown) => boolean }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ people: Person[] }>(`/api/portal/${slug}/workouts`)
      .then((r) => setPeople(r.people))
      .catch((err) => {
        if (!signedOut(err)) setError("Your workouts didn't load. Reload this page to try again.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  if (!people.length && !error) return null;
  const several = people.length > 1;

  async function open(personId: string, page = "") {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ path: string }>(`/api/portal/${slug}/workouts`, { body: {} });
      firstPerson.set(personId);
      window.location.assign(`${r.path}${page}`);
    } catch (err) {
      setBusy(false);
      if (!signedOut(err)) setError(err instanceof ApiError ? err.message : "That didn't work. Please try again.");
    }
  }

  return (
    <section className="card stack" aria-labelledby="workouts-title">
      <h2 id="workouts-title">Workouts</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {people.map((p) => (
        <div key={p.id} className="stack" style={{ gap: "0.5rem" }}>
          {several && <h3 style={{ margin: 0 }}>{p.name}</h3>}
          {p.answers > 0 && (
            <div className="alert alert-info stack" style={{ gap: "0.5rem" }}>
              <strong>{p.answers === 1 ? "Your trainer answered your video." : `Your trainer answered ${p.answers} of your videos.`}</strong>
              <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} disabled={busy} onClick={() => void open(p.id, "/videos")}>
                Read {p.answers === 1 ? "the answer" : "the answers"}
                {several && <span className="visually-hidden">{` for ${p.name}`}</span>}
              </button>
            </div>
          )}
          {p.next && (
            <p style={{ margin: 0 }}>
              <strong style={{ display: "block" }}>{p.next.startedToday ? "Today" : "Next"}: {p.next.day}</strong>
              <span className="hint">{p.next.program}, {p.next.exercises} {p.next.exercises === 1 ? "exercise" : "exercises"}</span>
            </p>
          )}
          <p style={{ margin: 0 }}>{p.last ? `Last workout: ${longDate(p.last.day)}. ${some(p.last.exercises)}.` : "Nothing logged yet."}</p>
          {p.access === "look" && <p className="hint" style={{ margin: 0 }}>You can look at past workouts but not add to them, because the membership isn't active.</p>}
          <button className="btn" type="button" style={{ justifySelf: "start" }} disabled={busy} onClick={() => void open(p.id)}>
            Open workouts
            {several && <span className="visually-hidden">{` for ${p.name}`}</span>}
          </button>
        </div>
      ))}
    </section>
  );
}
