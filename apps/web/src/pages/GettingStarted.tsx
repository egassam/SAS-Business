import { useEffect, useState } from "react";
import { Link } from "react-router";
import { SETUP_STEPS, type SetupStepId } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { gettingStarted, stepsLeft, type GettingStartedState } from "../lib/getting-started";

/** The whole Getting started list. Each step ticks itself off once it's really done. */
export function GettingStarted() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<GettingStartedState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = business?.id;
  const owner = business?.permissions.includes("business:manage");
  useEffect(() => {
    if (id && owner) gettingStarted.get(id).then(setS).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the list."));
  }, [id, owner]);

  if (!business) return <p role="status">Loading…</p>;
  async function save(body: { hidden?: boolean; skip?: { id: SetupStepId; on: boolean } }) {
    setError(null);
    const before = s;
    // The box changes right away; it goes back if saving fails.
    if (body.hidden !== undefined) setS((x) => x && { ...x, hidden: body.hidden! });
    try {
      setS(await gettingStarted.save(id!, body));
    } catch (e) {
      setS(before);
      setError(e instanceof ApiError ? e.message : "Could not save. Try again.");
    }
  }
  const left = s ? stepsLeft(s).length : 0;
  return (
    <div className="stack">
      <PageTitle sub="What to set up first. Each step ticks itself off once it's done.">Getting started</PageTitle>
      {!owner && <Alert kind="info">Only the owner sets up the business.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {owner && !s && !error && <p role="status">Loading…</p>}
      {s && (
        <>
          <p role="status">{left === 0 ? "Everything is set up." : `${s.steps.length - left} of ${s.steps.length} done.`}</p>
          <ol className="setup-list">
            {s.steps.map((x) => {
              const step = SETUP_STEPS.find((d) => d.id === x.id)!;
              return (
                <li key={x.id} className="card stack">
                  <h2 style={{ margin: 0, fontSize: "1.05rem" }}>
                    <span aria-hidden="true">{x.done ? "✅ " : x.skipped ? "➖ " : "⬜ "}</span>
                    {step.title}
                    <span className="visually-hidden">{x.done ? " (done)" : x.skipped ? " (not needed)" : " (to do)"}</span>
                  </h2>
                  <p className="hint" style={{ margin: 0 }}>
                    {x.skipped && !x.done ? "You marked this as not needed." : step.hint}
                  </p>
                  <div className="row">
                    <Link className={x.done || x.skipped ? "btn btn-secondary" : "btn"} to={step.to} aria-label={`Open: ${step.title}`}>
                      Open
                    </Link>
                    {!x.done && (
                      <button type="button" className="btn btn-secondary" aria-label={`${x.skipped ? "I do need this" : "I don't need this"}: ${step.title}`} onClick={() => save({ skip: { id: x.id, on: !x.skipped } })}>
                        {x.skipped ? "I do need this" : "I don't need this"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          <label className="choice">
            <input type="checkbox" checked={!s.hidden} onChange={(e) => save({ hidden: !e.target.checked })} />
            <span>
              <strong>Show this on my home screen until it's all done</strong>
            </span>
          </label>
        </>
      )}
    </div>
  );
}
