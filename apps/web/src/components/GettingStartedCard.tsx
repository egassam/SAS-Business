import { useEffect, useState } from "react";
import { Link } from "react-router";
import { SETUP_STEPS } from "@sas/core";
import { gettingStarted, stepsLeft, type GettingStartedState } from "../lib/getting-started";

/** On the owner's home screen until everything's set up (ideas list, 2026-12-18): what's done, and the next step. Hidden with one tap; More, Getting started brings it back. */
export function GettingStartedCard({ businessId }: { businessId: string }) {
  const [s, setS] = useState<GettingStartedState | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    gettingStarted.get(businessId).then(setS).catch(() => setS(null));
  }, [businessId]);
  if (!s || s.hidden) return null;
  const left = stepsLeft(s);
  if (left.length === 0) return null;
  const next = SETUP_STEPS.find((x) => x.id === left[0]!.id)!;
  const ready = s.steps.length - left.length;
  return (
    <section className="card stack" aria-labelledby="getting-started-title">
      <h2 id="getting-started-title">Getting started</h2>
      <p className="hint" style={{ margin: 0 }}>
        {ready} of {s.steps.length} done. Next: {next.hint}
      </p>
      <Link className="btn btn-block" to={next.to}>
        {next.title}
      </Link>
      <div className="row">
        <Link className="btn btn-secondary" to="/getting-started">
          See the whole list
        </Link>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setError(false);
            gettingStarted.save(businessId, { hidden: true }).then(setS).catch(() => setError(true));
          }}
        >
          Hide this
        </button>
      </div>
      {error && (
        <p role="alert" className="error-text">
          Couldn't hide it. Try again.
        </p>
      )}
    </section>
  );
}
