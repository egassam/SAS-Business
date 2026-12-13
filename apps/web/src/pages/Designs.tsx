import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { DESIGN_KINDS, designFormat, designKind } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { dayIn, shortDate } from "../lib/dates";
import { designs as api, type Design } from "../lib/designs";

/** The design studio: start a new design from a kind, or open a saved one. */
export function Designs() {
  const { business } = useCurrentBusiness();
  const [list, setList] = useState<Design[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId) return;
    api
      .list(businessId)
      .then((r) => setList(r.designs))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load designs." }));
  }, [businessId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Design studio</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can use the design studio.</Alert>
      </div>
    );
  }

  async function remove(d: Design) {
    try {
      await api.remove(business!.id, d.id);
      setConfirm(null);
      setMessage({ kind: "success", text: `Deleted "${d.fields.headline || d.fields.person}".` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not delete." });
    }
  }

  return (
    <div className="stack">
      <p>
        <Link to="/marketing">
          <span aria-hidden="true">‹ </span>Marketing
        </Link>
      </p>
      <PageTitle sub="Pick what you want to make. It uses your logo, colors and business name.">Design studio</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <section className="stack" aria-labelledby="new-design-title">
        <h2 id="new-design-title">Make something new</h2>
        <ul className="report-grid">
          {DESIGN_KINDS.map((k) => (
            <li key={k.id}>
              <Link className="report-tile" to={`/marketing/designs/new?kind=${k.id}`}>
                <span className="report-icon" aria-hidden="true">
                  {k.icon}
                </span>
                <strong>{k.label}</strong>
                <span className="hint">{k.hint}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="stack" aria-labelledby="saved-designs-title">
        <h2 id="saved-designs-title">Your designs</h2>
        {!list && !message && <p role="status">Loading…</p>}
        {list && list.length === 0 && <p className="muted">Nothing saved yet. Designs you save show up here.</p>}
        {list && list.length > 0 && (
          <ul className="visit-list">
            {list.map((d) => {
              const name = d.fields.headline || d.fields.person || designKind(d.kind).label;
              return (
                <li key={d.id} className="card stack" style={{ gap: "0.5rem" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{name}</strong>
                      <br />
                      <span className="hint">
                        {designKind(d.kind).label} · {designFormat(d.format).label} · {shortDate(dayIn(d.updatedAt, business?.timezone))}
                      </span>
                    </span>
                    <span className="row">
                      <Link className="btn btn-secondary" to={`/marketing/designs/${d.id}`}>
                        Open<span className="visually-hidden"> {name}</span>
                      </Link>
                      <button className="btn btn-secondary" aria-expanded={confirm === d.id} onClick={() => setConfirm(confirm === d.id ? null : d.id)}>
                        Delete<span className="visually-hidden"> {name}</span>
                      </button>
                    </span>
                  </div>
                  {confirm === d.id && (
                    <div className="row">
                      <span>Delete this design?</span>
                      <button className="btn btn-danger" onClick={() => remove(d)}>
                        Yes, delete
                      </button>
                      <button className="btn btn-secondary" onClick={() => setConfirm(null)}>
                        Keep it
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
