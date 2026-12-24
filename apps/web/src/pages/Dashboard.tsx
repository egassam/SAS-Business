import { AgreementPrompt } from "../components/AgreementPrompt";
import { EstTaxDueCard } from "../components/EstTaxDueCard";
import { EstimateAnswersCard } from "../components/EstimateAnswersCard";
import { BillsDueCard } from "../components/BillsDueCard";
import { CardsToChargeCard } from "../components/CardsToCharge";
import { NotesToFinish } from "../components/NotesToFinish";
import { WorkoutsCard } from "../components/WorkoutsCard";
import { BringBackCard } from "../components/BringBackCard";
import { TimeClockCard } from "../components/TimeClockCard";
import { GettingStartedCard } from "../components/GettingStartedCard";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { MODULES, MODULE_ICONS, getTemplate, type ModuleId } from "../lib/meta";
import { useSession } from "../lib/session";

/** Tools that have screens today, and where their button goes. The rest say "Soon". */
/** Short names, so every tool fits in one row across, even on a phone. */
const SHORT_NAMES: Record<string, string> = { scheduling: "Schedule", retention: "Retention", pos: "Sales", accounting: "Accounting", marketing: "Marketing", software: "Software" };

const OPEN_LINKS: Partial<Record<ModuleId, { to: string }>> = {
  scheduling: { to: "/schedule" },
  retention: { to: "/retention" },
  pos: { to: "/sales" },
  accounting: { to: "/accounting" },
  marketing: { to: "/marketing" },
  software: { to: "/software" },
};

export function Dashboard() {
  const { me } = useSession();
  const { business, error } = useCurrentBusiness();
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business) return <p role="status">Loading your business…</p>;
  const template = getTemplate(business.templateId);
  const firstName = me?.user.name.split(" ")[0] ?? "";

  return (
    <div className="stack">
      <PageTitle sub={`${business.branding.displayName} · ${template?.name ?? "Business"}`}>{`Welcome, ${firstName}`}</PageTitle>
      <AgreementPrompt />
      {!business.mfaRequired && <TimeClockCard businessId={business.id} timezone={business.timezone} card />}
      {!business.mfaRequired && business.permissions.includes("business:manage") && !business.platform && business.plan?.status !== "practice" && <GettingStartedCard businessId={business.id} />}
      {!business.mfaRequired && business.permissions.includes("notes:write") && business.permissions.includes("phi:read") && <NotesToFinish businessId={business.id} card />}
      {!business.mfaRequired && business.permissions.includes("sales:write") && <CardsToChargeCard businessId={business.id} />}
      {!business.mfaRequired && !business.menuOff.includes("estimates") && business.permissions.includes("finance:write") && business.permissions.includes("phi:read") && <EstimateAnswersCard businessId={business.id} />}
      {!business.mfaRequired && business.modules.includes("retention") && business.permissions.includes("schedule:write") && <BringBackCard businessId={business.id} />}
      {!business.mfaRequired && business.permissions.includes("schedule:read") && !business.menuOff.includes("workouts") && <WorkoutsCard businessId={business.id} />}
      {!business.mfaRequired && business.modules.includes("accounting") && business.permissions.includes("finance:write") && <BillsDueCard businessId={business.id} />}
      {!business.mfaRequired && business.modules.includes("accounting") && business.permissions.includes("business:manage") && <EstTaxDueCard businessId={business.id} />}
      {business.mfaRequired && (
        <Alert kind="error">
          <strong>Action needed:</strong> this business handles health information. <Link to="/account/two-step">Turn on two-step sign-in</Link> to use it.
        </Alert>
      )}
      <section aria-labelledby="tools-title" className="stack">
        <h2 id="tools-title">Your tools</h2>
        {business.modules.length === 0 ? (
          <p>
            No tools are turned on. <Link to="/modules">Choose your tools</Link>.
          </p>
        ) : (
          <ul className="tool-list">
            {business.modules.map((id) => {
              const m = MODULES[id as ModuleId];
              if (!m) return null;
              const open = OPEN_LINKS[m.id];
              // One line per tool: the whole line opens it. The summary is a tooltip.
              return (
                <li key={id}>
                  {open ? (
                    <Link className="tool-row" to={open.to} title={`${m.name}: ${m.summary}`}>
                      <span className="tool-icon" aria-hidden="true">
                        {MODULE_ICONS[m.id]}
                      </span>
                      <span className="tool-name">
                        <span className="visually-hidden">Open </span>
                        {SHORT_NAMES[m.id] ?? m.name}
                      </span>
                    </Link>
                  ) : (
                    <div className="tool-row is-soon" title={`${m.name}: ${m.summary}`}>
                      <span className="tool-icon" aria-hidden="true">
                        {MODULE_ICONS[m.id]}
                      </span>
                      <span className="tool-name">{SHORT_NAMES[m.id] ?? m.name}</span>
                      <span className="tool-soon">{m.status === "available" ? "Ready" : "Soon"}</span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
