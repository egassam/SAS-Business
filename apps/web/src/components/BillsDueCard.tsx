import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { bills } from "../lib/bills";

/** On the home screen, for the owner and bookkeepers: bills past due or due in the next few days. Hidden when none. */
export function BillsDueCard({ businessId }: { businessId: string }) {
  const [s, setS] = useState<Awaited<ReturnType<typeof bills.summary>> | null>(null);
  useEffect(() => {
    bills.summary(businessId).then(setS).catch(() => setS(null));
  }, [businessId]);
  if (!s || s.overdue.count + s.dueSoon.count === 0) return null;
  const total = s.overdue.count + s.dueSoon.count;
  const parts = [
    s.overdue.count ? `${s.overdue.count} past due (${formatCents(s.overdue.cents)})` : "",
    s.dueSoon.count ? `${s.dueSoon.count} due in the next 3 days (${formatCents(s.dueSoon.cents)})` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <section className="card stack" aria-labelledby="bills-due-card-title">
      <h2 id="bills-due-card-title">
        {total} {total === 1 ? "bill" : "bills"} to pay
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        {parts}.
      </p>
      <Link className="btn btn-block" to="/accounting/books/bills">
        See bills
      </Link>
    </section>
  );
}
