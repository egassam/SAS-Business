import { useEffect, useRef } from "react";
import { shortDate } from "../lib/dates";
import type { ConflictInfo } from "../lib/scheduling";
import { Alert } from "./Alert";

/** Explains a double-booking: the dates that would collide, including far-future ones. */
export function ConflictAlert({ message, conflicts }: { message: string; conflicts: ConflictInfo[] }) {
  const box = useRef<HTMLDivElement>(null);
  // Bring the message into view and focus it: the button that caused it may be far below.
  useEffect(() => {
    box.current?.focus();
    box.current?.scrollIntoView({ block: "center" });
  }, [message, conflicts]);
  return (
    <div ref={box} tabIndex={-1} className="focus-target">
    <Alert kind="error">
      <p style={{ margin: 0 }}>
        <strong>That would double-book.</strong> {message}
      </p>
      {conflicts.length > 0 && (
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
      )}
    </Alert>
    </div>
  );
}
