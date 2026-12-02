import { useState } from "react";
import { Link } from "react-router";

interface QuickLink {
  to: string;
  label: string;
  icon: string;
  /** Shown only to people whose role can use that screen. */
  allowed: (has: (p: string) => boolean) => boolean;
}

const always = () => true;
const canReport = (has: (p: string) => boolean) => has("sales:write") || has("finance:read");

/** Every other part of the app, one tap from the schedule (the most used screen). */
const LINKS: QuickLink[] = [
  { to: "/quick-sale", label: "Quick sale", icon: "🛒", allowed: (has) => has("sales:write") },
  { to: "/checkout", label: "New sale", icon: "💳", allowed: (has) => has("sales:write") },
  { to: "/sales", label: "Sales", icon: "💵", allowed: canReport },
  { to: "/clients", label: "Clients", icon: "👥", allowed: (has) => has("phi:read") },
  { to: "/accounting", label: "Accounting", icon: "📊", allowed: (has) => has("finance:read") },
  { to: "/marketing/designs", label: "Design studio", icon: "🎨", allowed: (has) => has("marketing:write") },
  { to: "/invoices", label: "Invoices", icon: "📨", allowed: (has) => has("finance:read") && has("phi:read") },
  { to: "/accounting/expenses", label: "Add expense", icon: "🧾", allowed: (has) => has("finance:write") },
  { to: "/accounting/mileage", label: "Log a trip", icon: "🚗", allowed: (has) => has("finance:write") },
  { to: "/gift-certificates", label: "Gift certificates", icon: "🎁", allowed: canReport },
  { to: "/packages", label: "Packages", icon: "📦", allowed: canReport },
  { to: "/availability", label: "Hours and time off", icon: "🕘", allowed: always },
  { to: "/team", label: "Team", icon: "👥", allowed: (has) => has("members:manage") },
  { to: "/online-booking", label: "Online booking", icon: "🌐", allowed: (has) => has("business:manage") },
  { to: "/email", label: "Email reminders", icon: "✉️", allowed: (has) => has("business:manage") },
  { to: "/more", label: "Everything else", icon: "☰", allowed: always },
];

const KEY = "sas.schedule.quickLinksOpen";

function readOpen(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function QuickLinks({ permissions }: { permissions: string[] }) {
  const has = (p: string) => permissions.includes(p);
  // Open by default; the choice to hide them is remembered on this device only.
  // The browser keeps the open/closed state; React only sets where it starts.
  const [startOpen] = useState(readOpen);
  const links = LINKS.filter((l) => l.allowed(has));
  return (
    <details
      className="quick-links"
      open={startOpen}
    >
      <summary
        onClick={(e) => {
          // Saved on the tap itself (Enter and Space also click a summary); the toggle event comes later.
          const next = !(e.currentTarget.parentElement as HTMLDetailsElement).open;
          try {
            localStorage.setItem(KEY, next ? "1" : "0");
          } catch {
            // Storage can be blocked; the links still work.
          }
        }}
      >
        Quick links
      </summary>
      <nav aria-label="Quick links">
        <ul>
          {links.map((l) => (
            <li key={l.to}>
              <Link to={l.to}>
                <span aria-hidden="true">{l.icon}</span>
                <span>{l.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </details>
  );
}
