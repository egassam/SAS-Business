import { useEffect } from "react";

/** Sets the page heading and the browser tab title together. */
export function PageTitle({ children, sub }: { children: string; sub?: string }) {
  useEffect(() => {
    document.title = `${children} · No Sass Business`;
  }, [children]);
  return (
    <header className="stack" style={{ marginBottom: "1rem" }}>
      <h1>{children}</h1>
      {sub && <p className="muted">{sub}</p>}
    </header>
  );
}
