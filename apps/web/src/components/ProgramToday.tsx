import { Link } from "react-router";
import { dayFor, type Program, type ProgramDay } from "@sas/core";
import type { LoggedSet, Plan, PublicExercise } from "../lib/workouts";

/** The program's day for today: the one being done, or the next one. `waiting`: exercises of sets still on the phone. */
export function todaysDay(program: Program, sets: LoggedSet[], waiting: string[], today: string): ProgramDay {
  const lastDay = sets.find((s) => s.day < today)?.day;
  const on = (day?: string) => (day ? sets.filter((s) => s.day === day).map((s) => s.exerciseId) : []);
  return program.days[dayFor(program.days, [...on(today), ...waiting], on(lastDay))]!;
}

/** The person's program: today's part first, the rest below it. */
export function ProgramToday({ gym, plan, exercises, sets, waiting, today }: { gym: string; plan: Plan; exercises: PublicExercise[]; sets: LoggedSet[]; waiting: string[]; today: string }) {
  const { program } = plan;
  const now = todaysDay(program, sets, waiting, today);
  const done = (id: string) => sets.filter((s) => s.day === today && s.exerciseId === id).length + waiting.filter((x) => x === id).length;
  const lines = (d: ProgramDay, progress: boolean) => (
    <ol className="workout-lines">
      {d.items.map((i) => {
        const e = exercises.find((x) => x.id === i.exerciseId);
        const n = done(i.exerciseId);
        return (
          <li key={i.exerciseId}>
            {e ? <Link to={`/workout/${gym}/${e.code}`}>{e.name}</Link> : "An exercise that isn't in the list any more"}: {i.sets} {i.sets === 1 ? "set" : "sets"}
            {i.target && ` of ${i.target}`}
            {progress && n > 0 && <strong> ({n >= i.sets ? "done" : `${n} done`})</strong>}
            {e?.broken && <span className="badge badge-warn">Reported broken</span>}
            {i.note && <span className="hint" style={{ display: "block" }}>{i.note}</span>}
          </li>
        );
      })}
    </ol>
  );
  return (
    <section className="card stack" aria-labelledby="program-title">
      <h2 id="program-title" style={{ margin: 0 }}>{program.name}</h2>
      {program.about && <p style={{ margin: 0 }}>{program.about}</p>}
      <h3 style={{ margin: 0 }}>Today: {now.name}</h3>
      {lines(now, true)}
      {program.days.length > 1 && (
        <details>
          <summary>The other days</summary>
          <div className="stack" style={{ marginTop: "0.75rem" }}>
            {program.days.filter((d) => d !== now).map((d, i) => (
              <div key={i}>
                <h3 style={{ margin: "0 0 0.35rem" }}>{d.name}</h3>
                {lines(d, false)}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
