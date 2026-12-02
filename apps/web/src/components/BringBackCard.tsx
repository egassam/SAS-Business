import { useEffect, useState } from "react";
import { Link } from "react-router";
import { retention } from "../lib/retention";

/** On the home screen: how many clients to reach out to, with a link to the list. Hidden when none. */
export function BringBackCard({ businessId }: { businessId: string }) {
  const [n, setN] = useState<{ due: number; late: number } | null>(null);
  useEffect(() => {
    retention.summary(businessId).then(setN).catch(() => setN(null));
  }, [businessId]);
  if (!n || n.due + n.late === 0) return null;
  const total = n.due + n.late;
  const parts = [n.late ? `${n.late} past their usual time` : "", n.due ? `${n.due} due this week` : ""].filter(Boolean).join(", ");
  return (
    <section className="card stack" aria-labelledby="bring-back-card-title">
      <h2 id="bring-back-card-title">
        {total} {total === 1 ? "client" : "clients"} to bring back
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        {parts}. A quick text or call fills your calendar.
      </p>
      <Link className="btn btn-block" to="/bring-back">
        See who
      </Link>
    </section>
  );
}
