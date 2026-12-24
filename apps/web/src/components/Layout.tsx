import { useEffect, useRef, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { currentBusinessSummary, useCurrentBusiness } from "../lib/business";
import type { ModuleId } from "../lib/meta";
import { useSession } from "../lib/session";
import { BrandTheme } from "./BrandTheme";
import { BusinessSwitcher } from "./BusinessSwitcher";
import { HelpButton, HelpProvider } from "./HelpButton";
import { IdleWarning } from "./IdleWarning";
import { HipaaAgreementPage } from "../pages/HipaaAgreement";
import { HipaaAgreementBanner, mustSignNow } from "./HipaaAgreementBanner";
import { PlanBanner } from "./PlanBanner";
import { PracticeBanner } from "./PracticeBanner";
import { ServiceNotice } from "./ServiceNotice";
import { PoweredBy, SasLogo } from "./SasLogo";

/** The main menu; a tab whose tool is off in Modules is left out. */
const NAV: Array<{ to: string; label: string; icon: string; module?: ModuleId }> = [
  { to: "/", label: "Home", icon: "🏠" },
  { to: "/schedule", label: "Schedule", icon: "📅", module: "scheduling" },
  { to: "/clients", label: "Clients", icon: "👥" },
  { to: "/sales", label: "Sales", icon: "💵", module: "pos" },
  { to: "/more", label: "More", icon: "☰" },
];

export function Layout({ children, showNav: nav = true }: { children: ReactNode; showNav?: boolean }) {
  const { me, signOut, lock } = useSession();
  const { business } = useCurrentBusiness();
  const location = useLocation();
  // Decided here, not around the layout: one that stays in place doesn't take the focus from the lock screen.
  const signFirst = !!me && nav && mustSignNow(business, location.pathname);
  const showNav = nav && !signFirst;
  const brand = me ? business?.branding : undefined;
  const name = brand ? (
    <span className="business-brand">
      {brand.logoUrl && <img src={brand.logoUrl} alt="" className="business-logo" />}
      <span>{brand.displayName}</span>
    </span>
  ) : (
    <SasLogo />
  );
  const main = useRef<HTMLElement>(null);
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

  const helpFor = me && showNav && business && business.permissions.includes("ai:use") && !business.mfaRequired ? business.id : null;

  return (
    <HelpProvider businessId={helpFor}>
    <div className="shell">
      <BrandTheme palette={brand?.brandColor ? brand.palette : null} />
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="topbar">
        {me && me.businesses.length > 1 ? (
          // Also on a closed business's screen (no branding then), so there's always a way back.
          <BusinessSwitcher businesses={me.businesses} currentId={business?.id ?? currentBusinessSummary(me)?.id ?? null}>
            {brand ? name : <span className="business-brand">{currentBusinessSummary(me)?.name ?? "Your businesses"}</span>}
          </BusinessSwitcher>
        ) : (
          <NavLink to="/" className="brand">
            {name}
          </NavLink>
        )}
        {me && (
          <span className="row" style={{ gap: "0.5rem" }}>
            <HelpButton />
            {me.user.hasPin && (
              <button className="btn btn-secondary" onClick={() => void lock()}>
                Lock
              </button>
            )}
            <button className="btn btn-secondary" onClick={() => void signOut()}>
              Sign out
            </button>
          </span>
        )}
      </header>
      {me && showNav && (
        <nav className="nav" aria-label="Main">
          <ul>
            {NAV.filter((i) => !i.module || !business || business.modules.includes(i.module)).map((item) => (
              <li key={item.to}>
                <NavLink to={item.to} end={item.to === "/" || item.to === "/sales"}>
                  <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                  <span>{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
          <div className="nav-powered">
            <PoweredBy />
          </div>
        </nav>
      )}
      <main id="main" ref={main} tabIndex={-1}>
        <PracticeBanner />
        <PlanBanner />
        {me && showNav && <HipaaAgreementBanner />}
        {me && showNav && <ServiceNotice />}
        {signFirst ? <HipaaAgreementPage asked /> : children}
      </main>
      <IdleWarning />
    </div>
    </HelpProvider>
  );
}
