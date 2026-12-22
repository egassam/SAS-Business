import { setText } from "@sas/core";
import { longDate } from "../lib/dates";
import { byDay, type LoggedSet } from "../lib/workouts";

/** Workouts by day, newest first. */
export function WorkoutDays({ sets, today, level = 3 }: { sets: LoggedSet[]; today: string; level?: 2 | 3 }) {
  const H = `h${level}` as "h2" | "h3";
  return (
    <>
      {byDay(sets).map((d) => (
        <section key={d.day} className="card stack" aria-labelledby={`day-${d.day}`} style={{ gap: "0.5rem" }}>
          <H id={`day-${d.day}`} style={{ margin: 0 }}>
            {d.day === today ? "Today" : longDate(d.day)}
          </H>
          <ul className="workout-lines">
            {d.exercises.map((e) => (
              <li key={e.id}>
                <strong>{e.name}</strong>: {e.sets.map((s) => setText(s.measure, s.set)).join(", ")}
                {e.sets.some((s) => s.byTrainer) && <span className="hint"> (logged by a trainer)</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
