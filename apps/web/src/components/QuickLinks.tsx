import { Link } from "react-router";

interface QuickLink {
  to: string;
  label: string;
  icon: string;
  /** Shown only to people whose role can use that screen. */
  allowed: (has: (p: string) => boolean) => boolean;
}

/**
 * Three links in one slim row above the schedule (owner, 2026-12-11: "remove them all except the
 * sales ones and gift certificate"). Everything else is in the bottom menu and More.
 */
const LINKS: QuickLink[] = [
  { to: "/quick-sale", label: "Quick sale", icon: "🛒", allowed: (has) => has("sales:write") },
  { to: "/checkout", label: "New sale", icon: "💳", allowed: (has) => has("sales:write") },
  { to: "/gift-certificates", label: "Gift certificates", icon: "🎁", allowed: (has) => has("sales:write") || has("finance:read") },
];

export function QuickLinks({ permissions }: { permissions: string[] }) {
  const has = (p: string) => permissions.includes(p);
  const links = LINKS.filter((l) => l.allowed(has));
  if (links.length === 0) return null;
  return (
    <nav className="quick-links" aria-label="Quick links">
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
  );
}
