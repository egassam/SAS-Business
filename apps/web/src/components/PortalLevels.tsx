import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { longDate } from "../lib/dates";
import { Alert } from "./Alert";

/** The student's level or belt in the client portal (owner, 2026-12-24), with the ones before it. Nothing until one is set. */
export function PortalLevels({ slug, signedOut }: { slug: string; signedOut: (err: unknown) => boolean }) {
  const [people, setPeople] = useState<Array<{ id: string; name: string; levels: Array<{ name: string; reachedOn: string }> }>>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    api<{ people: typeof people }>(`/api/portal/${slug}/levels`)
      .then((r) => setPeople(r.people))
      .catch((err) => {
        if (!signedOut(err)) setError(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  if (!people.length && !error) return null;
  return (
    <section className="card stack" aria-labelledby="levels-title">
      <h2 id="levels-title">Level</h2>
      {error && <Alert kind="error">Levels didn't load. Reload this page to try again.</Alert>}
      {people.map((p) => {
        const [now, ...before] = p.levels;
        return (
          <div key={p.id} className="stack" style={{ gap: "0.35rem" }}>
            {people.length > 1 && <h3 style={{ margin: 0 }}>{p.name}</h3>}
            <p style={{ margin: 0 }}>
              <strong>{now!.name}</strong> since {longDate(now!.reachedOn)}
            </p>
            {before.length > 0 && (
              <details>
                <summary>Earlier levels</summary>
                <ul>
                  {before.map((l, i) => (
                    <li key={i}>
                      {l.name}, {longDate(l.reachedOn)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        );
      })}
    </section>
  );
}
