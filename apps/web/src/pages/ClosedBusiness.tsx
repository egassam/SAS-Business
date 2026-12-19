import { useState } from "react";
import { Alert } from "../components/Alert";
import { CloseAccount } from "../components/CloseAccount";
import { DeleteNow } from "../components/DeleteNow";
import { DownloadData } from "../components/DownloadData";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError, type BusinessSummary } from "../lib/api";
import { useSession } from "../lib/session";

const longDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });

/**
 * Shown instead of the app while the business is closed and waiting to be deleted.
 * The owner can reopen it or download its data; anyone can close their own account.
 */
export function ClosedBusiness({ business }: { business: BusinessSummary }) {
  const { refresh, signOut } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = business.role === "owner";
  const deleteOn = longDate(business.closed!.deleteAfter);

  async function reopen() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/businesses/${business.id}/reopen`, { method: "POST" });
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't reopen the business. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle>{`${business.name} is closed`}</PageTitle>
      <section className="card stack" aria-labelledby="closed-title">
        <h2 id="closed-title">Deleted on {deleteOn}</h2>
        {owner ? (
          <>
            <p>
              Nobody can use {business.name} while it's closed, and on {deleteOn} everything in it is deleted for good. Changed your mind? Reopen it and
              everything is just as it was.
            </p>
            {error && <Alert kind="error">{error}</Alert>}
            <div>
              <button className="btn btn-block" type="button" onClick={reopen} disabled={busy}>
                {busy ? "Reopening…" : "Reopen business"}
              </button>
            </div>
          </>
        ) : (
          <p>Its owner closed {business.name}. Nothing in it can be seen anymore. If you think this is a mistake, contact the owner.</p>
        )}
      </section>
      {owner && <DownloadData businessId={business.id} />}
      {owner && <DeleteNow business={business} />}
      <CloseAccount />
      <div>
        <button className="btn btn-secondary" type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
    </div>
  );
}
