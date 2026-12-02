import { useEffect, useState } from "react";
import { Link } from "react-router";
import { longDate } from "../lib/dates";
import { bookLink, howOften, retention, type NextVisit as NextVisitData } from "../lib/retention";

/**
 * Right after checkout: book the client's next visit before they leave, on the day
 * their usual gap suggests. Hidden when they already have one booked.
 */
export function NextVisit({ businessId, clientId, clientName }: { businessId: string; clientId: string; clientName: string }) {
  const [v, setV] = useState<NextVisitData | null>(null);
  useEffect(() => {
    retention.client(businessId, clientId).then(setV).catch(() => setV(null));
  }, [businessId, clientId]);
  if (!v) return null;
  if (v.nextVisit) {
    return (
      <p className="muted no-print" style={{ margin: 0 }}>
        {clientName}'s next visit is booked for {longDate(v.nextVisit)}.
      </p>
    );
  }
  return (
    <section className="card stack no-print" aria-labelledby="next-visit-title">
      <h2 id="next-visit-title">Book {clientName}'s next visit</h2>
      <p className="hint" style={{ margin: 0 }}>
        {v.usualGapDays ? `They usually come ${howOften(v.usualGapDays)}.` : "Clients who book before they leave come back more often."} Suggested: {longDate(v.suggestedDate)}.
      </p>
      <Link className="btn btn-block" to={bookLink({ clientId, date: v.suggestedDate, serviceId: v.serviceId, staffUserId: v.staffUserId })}>
        Book the next visit
      </Link>
    </section>
  );
}
