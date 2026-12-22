import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { fitness } from "../lib/workouts";

type Sign = Awaited<ReturnType<typeof fitness.signs>>["signs"][number];

/** QR signs to print and put on the machines. */
export function WorkoutSigns() {
  const { business } = useCurrentBusiness();
  const [signs, setSigns] = useState<Sign[] | null>(null);
  const [left, setLeft] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const id = business?.id;
  useEffect(() => {
    if (!id) return;
    fitness
      .signs(id)
      .then((r) => setSigns(r.signs))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the signs."));
  }, [id]);
  if (!business) return null;
  const chosen = signs?.filter((s) => !left.includes(s.id)) ?? [];
  return (
    <div className="stack">
      <PageTitle>QR signs</PageTitle>
      <p className="no-print" style={{ margin: 0 }}><Link to="/workouts">Back to workouts</Link></p>
      {error ? (
        <Alert kind="error">{error}</Alert>
      ) : !signs ? (
        <p role="status">Loading…</p>
      ) : (
        <>
          <fieldset className="no-print">
            <legend className="legend">Which signs to print</legend>
            <div className="row" style={{ marginBottom: "0.5rem" }}>
              <button className="btn btn-secondary" type="button" onClick={() => setLeft([])}>Choose all</button>
              <button className="btn btn-secondary" type="button" onClick={() => setLeft(signs.map((s) => s.id))}>Choose none</button>
            </div>
            <div className="choice-list compact-list">
              {signs.map((s) => (
                <label key={s.id} className="choice compact">
                  <input type="checkbox" checked={!left.includes(s.id)} onChange={(e) => setLeft(e.target.checked ? left.filter((x) => x !== s.id) : [...left, s.id])} />
                  <span>{s.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn btn-block no-print" type="button" disabled={!chosen.length} onClick={() => window.print()}>
            Print {chosen.length} {chosen.length === 1 ? "sign" : "signs"}
          </button>
          <div className="member-cards">
            {chosen.map((s) => (
              <section key={s.id} className="member-card" aria-labelledby={`sign-${s.id}`}>
                <h2 id={`sign-${s.id}`} style={{ margin: 0, color: "#111" }}>{s.name}</h2>
                {/* The server makes the QR code from the machine's address alone. */}
                <span role="img" aria-label={`QR code for ${s.name}`} dangerouslySetInnerHTML={{ __html: s.qrSvg }} />
                <p style={{ margin: 0 }}>Scan to see how to use it and log your sets</p>
                <code>{s.url.replace(/^https?:\/\//, "")}</code>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
