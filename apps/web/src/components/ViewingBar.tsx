import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api } from "../lib/api";
import { viewing } from "../lib/practice";

/** On a client's pages opened with "View as client": who it is, and the way back to the app. */
export function ViewingBar() {
  const { pathname } = useLocation();
  const theirs = /^\/(workout|portal|book|book-class|class-booking|class-pack|join|member|gift|intake|visit)(\/|$)/.test(pathname);
  const [v] = useState(() => viewing.now());
  const [busy, setBusy] = useState(false);
  // Back in the app some other way (the browser's Back button): no longer viewing.
  useEffect(() => {
    if (!theirs) viewing.end();
  }, [theirs]);
  if (!v || !theirs) return null;
  async function back() {
    setBusy(true);
    // Ends the client's session; if that fails it ends by itself within hours.
    await api(v!.signOut, { method: "POST", body: {} }).catch(() => undefined);
    viewing.end();
    window.location.assign(v!.back);
  }
  return (
    <div className="alert alert-info no-print row viewing-bar" role="region" aria-label="Viewing as a client">
      <span>
        <strong>Viewing as {v.name}.</strong> Practice business: nothing here is real.
      </span>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void back()}>
        Back to the app
      </button>
    </div>
  );
}
