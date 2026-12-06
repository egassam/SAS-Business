import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { retention } from "../lib/retention";

type Tool = { to: string; icon: string; title: string; text: string; needs: "schedule:write" | "marketing:write" };

const TOOLS: Tool[] = [
  { to: "/bring-back", icon: "🔁", title: "Bring clients back", text: "Who's past their usual time and hasn't booked, with one tap to book, call, text or email.", needs: "schedule:write" },
  { to: "/marketing/automatic", icon: "⏰", title: "Automatic emails", text: "\"We miss you\", a thank-you after a first visit, and birthdays: sent on their own.", needs: "marketing:write" },
  { to: "/marketing/rewards", icon: "🎁", title: "Rewards", text: "Account credit for loyal clients and for clients who refer someone.", needs: "marketing:write" },
  { to: "/marketing/campaigns", icon: "✉️", title: "Win-back emails", text: "Send a \"we miss you\" or special offer email to clients you choose.", needs: "marketing:write" },
  { to: "/marketing/page", icon: "⭐", title: "Reviews", text: "Add your Google review link so your business page shows a Leave us a review button.", needs: "marketing:write" },
];

/** Customer retention: the tools that keep clients coming back, in one place. */
export function Retention() {
  const { business } = useCurrentBusiness();
  const [due, setDue] = useState<number | null>(null);
  const canBook = business?.permissions.includes("schedule:write") ?? false;

  useEffect(() => {
    if (!business || !canBook) return;
    retention
      .summary(business.id)
      .then((s) => setDue(s.due + s.late))
      .catch(() => setDue(null));
  }, [business, canBook]);

  if (!business) return <p role="status">Loading…</p>;
  const tools = TOOLS.filter((t) => business.permissions.includes(t.needs));

  return (
    <div className="stack">
      <PageTitle sub="Keep clients coming back: follow-ups, rewards, win-back emails and reviews.">Customer retention</PageTitle>
      {tools.length === 0 ? (
        <Alert kind="info">Retention tools are for people who book appointments and for the owner, admins and managers.</Alert>
      ) : (
        <ul className="report-grid">
          {tools.map((t) => (
            <li key={t.title}>
              <Link className="report-tile" to={t.to} state={{ from: "retention" }}>
                <span className="report-icon" aria-hidden="true">
                  {t.icon}
                </span>
                <strong>{t.title}</strong>
                {t.to === "/bring-back" && !!due && <span className="badge">{due === 1 ? "1 client to bring back" : `${due} clients to bring back`}</span>}
                <span className="hint">{t.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
