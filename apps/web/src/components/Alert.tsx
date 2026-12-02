import { useEffect, useRef, type ReactNode } from "react";

/**
 * Errors interrupt the screen reader (role="alert"); other messages wait politely.
 * A new success or error message that appears out of view (for example at the top
 * while someone is at the Save button on a phone) is scrolled into view, so it is seen.
 * It scrolls once per new message, never while someone keeps working.
 */
export function Alert({ kind, children }: { kind: "error" | "success" | "info"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || kind === "info") return;
    const text = `${kind}:${el.textContent ?? ""}`;
    if (shown.current === text) return;
    shown.current = text;
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= (window.innerHeight || document.documentElement.clientHeight)) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  });
  return (
    <div ref={ref} className={`alert alert-${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}
