import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { ClientVisit } from "../lib/training";
import { Alert } from "./Alert";
import { TrainerSays } from "./TrainerSays";

/** Personal training in the client portal (owner, 2026-12-23): exercises and next steps from their trainer. Only once a visit form is finished. */
export function PortalTraining({ slug, signedOut }: { slug: string; signedOut: (err: unknown) => boolean }) {
  const [people, setPeople] = useState<Array<{ id: string; name: string; visits: ClientVisit[] }>>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    api<{ people: typeof people }>(`/api/portal/${slug}/training`)
      .then((r) => setPeople(r.people))
      .catch((err) => {
        if (!signedOut(err)) setError(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  if (!people.length && !error) return null;
  const several = people.length > 1;
  return (
    <section className="card stack" aria-labelledby="training-title">
      <h2 id="training-title">From your trainer</h2>
      {error && <Alert kind="error">Your training visits didn't load. Reload this page to try again.</Alert>}
      {people.map((p) => (
        <div key={p.id} className="stack" style={{ gap: "0.5rem" }}>
          {several && <h3 style={{ margin: 0 }}>{p.name}</h3>}
          <TrainerSays visits={p.visits} heading={several ? "h4" : "h3"} />
        </div>
      ))}
    </section>
  );
}
