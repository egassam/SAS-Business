import { useEffect, useRef } from "react";
import { shortDate } from "../lib/dates";
import type { ConflictInfo, SkipPlan } from "../lib/scheduling";
import { Alert } from "./Alert";

const SHOW_FIRST = 10;

/**
 * Explains a double-booking: the dates that would collide, including far-future ones.
 * For a repeating booking it lists every date that doesn't work and offers to skip
 * just those and book the rest (unless it clashes with another never-ending series,
 * which no list of dates can fix).
 */
export function ConflictAlert({
  message,
  conflicts,
  skip,
  onSkip,
  busy,
}: {
  message: string;
  conflicts: ConflictInfo[];
  skip?: SkipPlan | null;
  onSkip?: (dates: string[]) => void;
  busy?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Bring the message into view and focus it: the button that caused it may be far below.
  useEffect(() => {
    box.current?.focus();
    box.current?.scrollIntoView({ block: "center" });
  }, [message, conflicts]);

  const canSkip = !!(skip?.possible && onSkip);
  const dateItem = (d: string) => <li key={d}>{shortDate(d)}</li>;

  return (
    <div ref={box} tabIndex={-1} className="focus-target">
      <Alert kind="error">
        <p style={{ margin: 0 }}>
          <strong>That would double-book.</strong> {canSkip ? "" : message}
        </p>
        {canSkip ? (
          <>
            <p style={{ margin: "0.5rem 0 0.25rem" }}>
              {skip!.dates.length === 1 ? "1 date doesn't work" : `${skip!.dates.length} dates don't work`} (someone is already booked then):
            </p>
            <ul style={{ margin: 0 }} aria-label="Dates that don't work">
              {skip!.dates.slice(0, SHOW_FIRST).map(dateItem)}
            </ul>
            {skip!.dates.length > SHOW_FIRST && (
              <details>
                <summary className="details-summary">Show all {skip!.dates.length} dates</summary>
                <ul style={{ margin: 0 }} aria-label="More dates that don't work">
                  {skip!.dates.slice(SHOW_FIRST).map(dateItem)}
                </ul>
              </details>
            )}
            <p style={{ margin: "0.5rem 0" }}>You can skip those dates and book every other one.</p>
            <button className="btn" type="button" disabled={busy} onClick={() => onSkip!(skip!.dates)}>
              Skip {skip!.dates.length === 1 ? "this date" : `these ${skip!.dates.length} dates`} and book the rest
            </button>
          </>
        ) : (
          conflicts.length > 0 && (
            <>
              <p style={{ margin: "0.5rem 0 0.25rem" }}>Dates that collide:</p>
              <ul style={{ margin: 0 }}>
                {conflicts.map((c, i) => (
                  <li key={i}>
                    {shortDate(c.date)} at {c.time} ({c.with === "staff" ? "staff member already booked" : "client already booked"})
                  </li>
                ))}
              </ul>
            </>
          )
        )}
        {skip && skip.forever.length > 0 && (
          <p style={{ margin: "0.5rem 0 0" }}>
            Skipping dates won't fix this: it clashes with {skip.forever[0]!.with === "staff" ? "another of this staff member's" : "another of this client's"} repeating
            appointments with no end date, starting {shortDate(skip.forever[0]!.date)}, so they would meet again and again forever. Choose another time or day, or
            change that appointment.
          </p>
        )}
        {skip && skip.tooMany && skip.forever.length === 0 && (
          <p style={{ margin: "0.5rem 0 0" }}>There are too many dates to skip. Choose another time or day.</p>
        )}
      </Alert>
    </div>
  );
}
