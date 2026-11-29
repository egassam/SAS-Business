import { useEffect, useRef, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { useSession } from "../lib/session";
import { IdleWarning } from "./IdleWarning";

const NAV = [
  { to: "/", label: "Home", icon: "🏠" },
  { to: "/modules", label: "Modules", icon: "🧩" },
  { to: "/activity", label: "Activity", icon: "🛡️" },
  { to: "/account", label: "Account", icon: "👤" },
];

export function Layout({ children, showNav = true }: { children: ReactNode; showNav?: boolean }) {
  const { me, signOut } = useSession();
  const main = useRef<HTMLElement>(null);
  const location = useLocation();
  const first = useRef(true);

  // Move focus to the new page's content on navigation, so screen readers and
  // keyboard users start at the top of what changed.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus();
  }, [location.pathname]);

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="topbar">
        <NavLink to="/" className="brand">SAS Business</NavLink>
        {me && (
          <button className="btn btn-secondary" onClick={() => void signOut()}>
            Sign out
          </button>
        )}
      </header>
      {me && showNav && (
        <nav className="nav" aria-label="Main">
          <ul>
            {NAV.map((item) => (
              <li key={item.to}>
                <NavLink to={item.to} end={item.to === "/"}>
                  <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                  <span>{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <main id="main" ref={main} tabIndex={-1}>
        {children}
      </main>
      <IdleWarning />
    </div>
  );
}
