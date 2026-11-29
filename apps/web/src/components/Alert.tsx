import type { ReactNode } from "react";

/** Errors interrupt the screen reader (role="alert"); other messages wait politely. */
export function Alert({ kind, children }: { kind: "error" | "success" | "info"; children: ReactNode }) {
  return (
    <div className={`alert alert-${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}
