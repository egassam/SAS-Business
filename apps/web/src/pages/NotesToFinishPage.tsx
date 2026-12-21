import { NotesToFinish } from "../components/NotesToFinish";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";

/** Notes to finish (owner, 2026-12-20): opened from the home screen card. A reminder in the app only, no email (owner, 2026-12-21). */
export function NotesToFinishPage() {
  const { business } = useCurrentBusiness();
  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <PageTitle sub="Your visits of the last two weeks without a signed SOAP note">Notes to finish</PageTitle>
      {business.permissions.includes("notes:write") ? <NotesToFinish businessId={business.id} /> : <p>SOAP notes are written by providers.</p>}
    </div>
  );
}
