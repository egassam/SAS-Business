import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { scheduling, type Client } from "../lib/scheduling";
import { Alert } from "./Alert";
import { ClientVisits } from "./ClientVisits";

/** On the Schedule: find a client by name and see all their visits (owner, 2026-12-12). */
export function ClientVisitSearch({ businessId }: { businessId: string }) {
  const [opened, setOpened] = useState(false);
  const [clients, setClients] = useState<Client[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Client | null>(null);

  // The client list (names) is loaded only once someone opens the search.
  useEffect(() => {
    if (!opened || clients) return;
    let current = true;
    scheduling
      .clients(businessId)
      .then((r) => current && setClients(r.clients))
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load clients."));
    return () => {
      current = false;
    };
  }, [opened, clients, businessId]);

  const q = search.trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  const matches = q && clients ? clients.filter((c) => c.name.toLowerCase().includes(q) || (digits.length >= 3 && c.phone.replace(/\D/g, "").includes(digits))).slice(0, 20) : [];

  return (
    <details className="card" onToggle={(e) => setOpened((e.target as HTMLDetailsElement).open)}>
      <summary>Find a client's visits</summary>
      <div className="stack" style={{ marginTop: "1rem" }}>
        {error && <Alert kind="error">{error}</Alert>}
        {picked ? (
          <section className="stack" aria-labelledby="cvs-title">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 id="cvs-title" style={{ margin: 0 }}>
                {picked.name}
              </h2>
              <button className="btn btn-secondary" type="button" onClick={() => { setPicked(null); setSearch(""); }}>
                Search again
              </button>
            </div>
            <ClientVisits businessId={businessId} clientId={picked.id} clientName={picked.name} />
          </section>
        ) : (
          <>
            <div className="field">
              <label htmlFor="cvs-search">Client name or phone</label>
              <input id="cvs-search" type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {!clients && !error && <p role="status">Loading clients…</p>}
            <p className="visually-hidden" role="status">
              {q && clients ? `${matches.length} ${matches.length === 1 ? "client" : "clients"} found` : ""}
            </p>
            {q && clients && matches.length === 0 && <p className="hint" style={{ margin: 0 }}>No client matches “{search.trim()}”.</p>}
            {matches.length > 0 && (
              <ul className="choice-list" aria-label="Matching clients">
                {matches.map((c) => (
                  <li key={c.id}>
                    <button className="btn btn-secondary btn-block" type="button" onClick={() => setPicked(c)}>
                      {c.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </details>
  );
}
