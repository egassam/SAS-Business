import { Link, useLocation } from "react-router";

/** Hubs a tool can be opened from. Tiles pass `state={{ from: "retention" }}` so the tool can lead back. */
const HUBS = {
  retention: { to: "/retention", label: "Customer retention" },
  marketing: { to: "/marketing", label: "Marketing" },
} as const;
export type Hub = keyof typeof HUBS;

/** "‹ Customer retention" or "‹ Marketing": back to the hub the person came from, else the given one. */
export function BackLink({ fallback }: { fallback: Hub }) {
  const from = (useLocation().state as { from?: string } | null)?.from;
  const hub = HUBS[from && from in HUBS ? (from as Hub) : fallback];
  return (
    <p>
      <Link to={hub.to}>
        <span aria-hidden="true">‹ </span>
        {hub.label}
      </Link>
    </p>
  );
}
