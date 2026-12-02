import { AgreementPrompt } from "../components/AgreementPrompt";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { CoachPanel } from "../components/CoachPanel";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { MODULES, MODULE_ICONS, getTemplate, type ModuleId } from "../lib/meta";
import { useSession } from "../lib/session";

/** Tools that have screens today, and where their button goes. The rest say "Coming soon". */
const OPEN_LINKS: Partial<Record<ModuleId, { to: string; label: string }>> = {
  scheduling: { to: "/schedule", label: "Open schedule" },
  pos: { to: "/sales", label: "Open sales" },
  accounting: { to: "/accounting", label: "Open accounting" },
  marketing: { to: "/marketing", label: "Open marketing" },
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
          <ul className="grid" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {business.modules.map((id) => {
              const m = MODULES[id as ModuleId];
              if (!m) return null;
              return (
                <li key={id} className="card stack">
                  <h3>
                    <span aria-hidden="true">{MODULE_ICONS[m.id]} </span>
                    {m.name}
                  </h3>
                  <p className="muted">{m.summary}</p>
                  {OPEN_LINKS[m.id] ? (
                    <Link className="btn btn-secondary" to={OPEN_LINKS[m.id]!.to}>
                      {OPEN_LINKS[m.id]!.label}
                    </Link>
                  ) : (
                    <span className="badge">{m.status === "available" ? "Ready" : "Coming soon"}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {!business.mfaRequired && <CoachPanel businessId={business.id} screen="dashboard" />}
    </div>
  );
}
