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

/** Workouts (the machine list and its videos) joins them on the Schedule once it's turned on (owner, 2026-12-23). */
const WORKOUTS: QuickLink = { to: "/workouts", label: "Workouts", icon: "🏋️", allowed: () => true };

export function QuickLinks({ permissions, workouts = false }: { permissions: string[]; workouts?: boolean }) {
  const has = (p: string) => permissions.includes(p);
  const links = [...LINKS, ...(workouts ? [WORKOUTS] : [])].filter((l) => l.allowed(has));
  if (links.length === 0) return null;
  return (
    <nav className="quick-links" aria-label="Quick links">
      <ul className={links.length === 4 ? "four" : undefined}>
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
