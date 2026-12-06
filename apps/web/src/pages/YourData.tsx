import { Alert } from "../components/Alert";
import { CloseBusiness } from "../components/CloseBusiness";
import { DownloadData } from "../components/DownloadData";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";

/**
 * Your data (owner): download everything the business has in the app as one ZIP file,
 * and close the business.
 */
export function YourData() {
  const { business } = useCurrentBusiness();
  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("business:manage")) {
    return (
      <div className="stack">
        <PageTitle>Your data</PageTitle>
        <Alert kind="info">Only the business's owner can download its data.</Alert>
      </div>
    );
  }
  return (
    <div className="stack">
      <PageTitle sub="Everything your business has in No SAS Business, in one file you keep.">Your data</PageTitle>
      <DownloadData businessId={business.id} />
      <CloseBusiness businessId={business.id} businessName={business.branding?.displayName || business.name} />
    </div>
  );
}
