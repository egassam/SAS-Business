import { formatMinute, groupTimes } from "@sas/core";

/** Open times as radio buttons, grouped under Morning (before 12), Afternoon (12 to 5) and Evening (after 5) (owner, 2026-12-14). */
export function TimeGroups({ times, value, onChange }: { times: number[]; value: number | null; onChange: (minute: number) => void }) {
  return (
    <>
      {groupTimes(times).map((g) => (
        <div key={g.id} className="stack" style={{ gap: "0.5rem" }} role="group" aria-labelledby={`times-${g.id}`}>
          <h3 id={`times-${g.id}`} className="time-group">
            {g.label}
          </h3>
          <div className="time-grid">
            {g.times.map((t) => (
              <label key={t} className="choice compact">
                <input type="radio" name="time" checked={value === t} onChange={() => onChange(t)} />
                <span>{formatMinute(t)}</span>
              </label>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
