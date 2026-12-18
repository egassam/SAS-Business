import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";

const TOOLS = [
  { to: "/marketing/ads", icon: "📣", title: "Ads", text: "Make an ad, post it yourself or run it on Facebook, Instagram or Google, and see what each new client cost.", ready: true },
  { to: "/marketing/designs", icon: "🎨", title: "Design studio", text: "Social posts, stories, flyers and business cards with your logo and colors. Download or print.", ready: true },
  { to: "/openings", icon: "⏳", title: "Last-minute openings", text: "Today's or tomorrow's open times as a social post or an email, with a link to book.", ready: true },
  { to: "/marketing/campaigns", icon: "✉️", title: "Email campaigns", text: "Specials, holiday promos and \"we miss you\" emails to your customers.", ready: true },
  { to: "/marketing/automatic", icon: "⏰", title: "Automatic emails", text: "\"We miss you\", a thank-you after a first visit, and birthdays: sent on their own.", ready: true },
  { to: "/marketing/rewards", icon: "🎁", title: "Rewards", text: "Account credit for loyal clients and for clients who refer someone.", ready: true },
  { to: "/marketing/page", icon: "🌐", title: "Business page", text: "A simple page about your business, services and prices, with online booking.", ready: true },
  { to: "/bring-back", icon: "🔁", title: "Bring clients back", text: "Who's past their usual time and hasn't booked, and how many clients come back.", ready: true },
  { to: "/marketing/planner", icon: "🗓️", title: "Post planner", text: "What to post and when, with ready-written ideas for every month. Post now or schedule it.", ready: true },
  { to: "/marketing/social", icon: "🔗", title: "Facebook and Instagram", text: "Connect your business's Page and Instagram once, then post straight from the post planner.", ready: true },
];

/** Marketing and advertising: the tools that help a business grow. */
export function Marketing() {
  const { business } = useCurrentBusiness();
  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Marketing</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can use marketing.</Alert>
      </div>
    );
  }
  return (
    <div className="stack">
      <PageTitle sub="Get the word out and bring in new customers.">Marketing</PageTitle>
      <ul className="report-grid">
        {TOOLS.map((t) => (
          <li key={t.title}>
            {t.ready ? (
              <Link className="report-tile" to={t.to} state={{ from: "marketing" }}>
                <span className="report-icon" aria-hidden="true">
                  {t.icon}
                </span>
                <strong>{t.title}</strong>
                <span className="hint">{t.text}</span>
              </Link>
            ) : (
              <div className="report-tile is-soon">
                <span className="report-icon" aria-hidden="true">
                  {t.icon}
                </span>
                <strong>
                  {t.title} <span className="badge">Coming next</span>
                </strong>
                <span className="hint">{t.text}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
      <Alert kind="info">
        The design studio has ready-written ideas for your type of business. AI that writes your posts and suggests designs isn't in the app yet; Help and gift
        certificate ideas already use AI.
      </Alert>
    </div>
  );
}
