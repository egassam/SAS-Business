import { longDate } from "../lib/dates";
import type { ClientVisit } from "../lib/training";

/** What a client sees of their finished training visits (owner, 2026-12-23): the plan for next time and homework first, then the exercises. */
export function TrainerSays({ visits, heading: H = "h3" }: { visits: ClientVisit[]; heading?: "h3" | "h4" }) {
  const [last, ...older] = visits;
  if (!last) return null;
  const exercises = (v: ClientVisit) => (
    <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
      {v.exercises.map((e, i) => (
        <li key={i}>
          <strong>{e.name}</strong>: {e.sets}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="stack" style={{ gap: "0.75rem" }}>
      {last.next && (
        <div>
          <H style={{ margin: 0 }}>Next time</H>
          <p className="note-text" style={{ margin: 0 }}>{last.next}</p>
        </div>
      )}
      {last.homework && (
        <div>
          <H style={{ margin: 0 }}>To do at home</H>
          <p className="note-text" style={{ margin: 0 }}>{last.homework}</p>
        </div>
      )}
      {last.exercises.length > 0 && (
        <div>
          <H style={{ margin: 0 }}>
            {longDate(last.date)} with {last.trainer}
          </H>
          {exercises(last)}
        </div>
      )}
      {older.some((v) => v.exercises.length) && (
        <details>
          <summary>Earlier visits</summary>
          <div className="stack" style={{ gap: "0.75rem", paddingTop: "0.5rem" }}>
            {older.filter((v) => v.exercises.length).map((v) => (
              <div key={v.id}>
                <H style={{ margin: 0 }}>
                  {longDate(v.date)} with {v.trainer}
                </H>
                {exercises(v)}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
