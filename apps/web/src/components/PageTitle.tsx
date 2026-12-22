import { useEffect } from "react";
import { useHelp } from "../lib/help";

/** Sets the page heading and the browser tab title together, with a "?" that says how this screen works. */
export function PageTitle({ children, sub }: { children: string; sub?: string }) {
  const help = useHelp();
  useEffect(() => {
    document.title = `${children} · No SAS Business`;
  }, [children]);
  return (
    <header className="stack" style={{ marginBottom: "1rem" }}>
      <div className="page-title">
        <h1>{children}</h1>
        {help && (
          <button type="button" className="btn btn-secondary help-here no-print" aria-haspopup="dialog" aria-label="About this screen" onClick={(e) => help(e.currentTarget, true)}>
            ?
          </button>
        )}
      </div>
      {sub && <p className="muted">{sub}</p>}
    </header>
  );
}
