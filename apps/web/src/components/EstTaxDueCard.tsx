import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { shortDate } from "../lib/dates";
import { estTax, type EstTaxDue } from "../lib/estimated-tax";

/**
 * On the owner's home screen (Replace QuickBooks part 7): the estimated tax payment due in the next 7 days, or
 * past due, until a payment for that quarter is recorded. Only once the helper is set up for the year.
 */
export function EstTaxDueCard({ businessId }: { businessId: string }) {
  const [due, setDue] = useState<EstTaxDue | null>(null);
  useEffect(() => {
    estTax
      .due(businessId)
      .then((r) => setDue(r.due))
      .catch(() => setDue(null));
  }, [businessId]);
  if (!due) return null;
  return (
    <section className="card stack" aria-labelledby="est-due-card-title">
      <h2 id="est-due-card-title">
        Estimated tax {due.late ? "past due" : "due"} {shortDate(due.due)}
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        Quarter {due.quarter} of {due.year}: about {formatCents(due.federalCents)} federal{due.stateCents ? ` and ${formatCents(due.stateCents)} state` : ""}. An estimate, not tax
        advice.
      </p>
      <Link className="btn btn-block" to="/accounting/books/estimated-tax">
        See it and record the payment
      </Link>
    </section>
  );
}
