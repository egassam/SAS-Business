import { useEffect, useState } from "react";
import { Link } from "react-router";
import { fitness } from "../lib/workouts";

/** Home: something in Workouts needs a look. Numbers only; the details are on the Workouts screen. */
export function WorkoutsCard({ businessId }: { businessId: string }) {
  const [n, setN] = useState<{ broken: number; hurts: number; videos: number } | null>(null);
  useEffect(() => {
    let on = true;
    fitness
      .home(businessId)
      .then(async (h) => {
        if (!h.on) return;
        const hurts = h.canEdit ? (await fitness.hurts(businessId).catch(() => ({ hurts: [] }))).hurts.length : 0;
        const videos = h.canEdit ? (await fitness.formChecks(businessId).catch(() => ({ checks: [] }))).checks.length : 0;
        if (on) setN({ broken: new Set(h.broken.map((b) => b.exerciseId)).size, hurts, videos });
      })
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [businessId]);
  if (!n || (!n.broken && !n.hurts && !n.videos)) return null;
  return (
    <section className="card stack" aria-labelledby="workouts-card-title">
      <h2 id="workouts-card-title" style={{ margin: 0 }}>Workouts</h2>
      <ul style={{ margin: 0 }}>
        {n.hurts > 0 && <li>{n.hurts === 1 ? "Someone said an exercise hurts" : `${n.hurts} reports that an exercise hurts`}</li>}
        {n.videos > 0 && <li>{n.videos === 1 ? "One video is waiting for your answer" : `${n.videos} videos are waiting for your answer`}</li>}
        {n.broken > 0 && <li>{n.broken === 1 ? "One machine is reported broken" : `${n.broken} machines are reported broken`}</li>}
      </ul>
      <Link className="btn" style={{ justifySelf: "start" }} to="/workouts">Open workouts</Link>
    </section>
  );
}
