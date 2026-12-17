import { Link } from "react-router";
import { useCurrentBusiness } from "../lib/business";

/** Read-only, or the last days of a free trial or a failed card: shown on every screen. */
export function PlanBanner() {
  const { business } = useCurrentBusiness();
  const p = business?.plan;
  if (!business || !p || p.status === "comped" || p.status === "practice" || p.status === "active") return null;
  const manager = business.permissions.includes("business:manage");
  const soon = !p.readOnly && p.daysLeft !== null && p.daysLeft <= 7;
  if (!p.readOnly && !soon) return null;
  const days = `${p.daysLeft} ${p.daysLeft === 1 ? "day" : "days"}`;
  const text = p.readOnly
    ? "Read-only: this business's No SAS Business plan isn't paid. You can still see and download everything."
    : p.reason === "payment_failed"
      ? `The last No SAS Business payment didn't go through. The business becomes read-only in ${days}.`
      : p.reason === "canceled"
        ? `Your No SAS Business plan ends in ${days}.`
        : `Your free trial ends in ${days}.`;
  return (
    <div className={`alert ${p.readOnly ? "alert-error" : "alert-info"} no-print`} role="region" aria-label="Your plan">
      <p style={{ margin: 0 }}>
        {text}{" "}
        {manager ? <Link to="/plan">{p.readOnly || p.reason === "trial" ? "Subscribe" : "See your plan"}</Link> : "Ask an owner or admin to subscribe."}
      </p>
    </div>
  );
}
