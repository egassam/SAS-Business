import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { CoachPanel } from "../components/CoachPanel";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { MODULES, MODULE_ICONS, getTemplate, type ModuleId } from "../lib/meta";
import { useSession } from "../lib/session";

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
                  {m.id === "scheduling" ? (
                    <Link className="btn btn-secondary" to="/schedule">
                      Open schedule
                    </Link>
                  ) : m.id === "pos" ? (
                    <Link className="btn btn-secondary" to="/sales">
                      Open sales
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
