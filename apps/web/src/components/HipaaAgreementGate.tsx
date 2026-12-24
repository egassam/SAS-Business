import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useCurrentBusiness } from "../lib/business";
import { HipaaAgreementPage } from "../pages/HipaaAgreement";
import { Layout } from "./Layout";

/** What an owner can still open before signing: their data, their plan and whether HIPAA applies. */
const OPEN = new Set(["/your-data", "/plan", "/hipaa"]);

/** The app, or the HIPAA agreement in its place for the owner of a business with clients that hasn't signed (owner, 2026-12-24). */
export function HipaaAgreementGate({ children }: { children: ReactNode }) {
  const { business } = useCurrentBusiness();
  const { pathname } = useLocation();
  if (business?.agreement === "now" && business.role === "owner" && !business.mfaRequired && !OPEN.has(pathname.replace(/\/+$/, ""))) {
    return (
      <Layout showNav={false}>
        <HipaaAgreementPage asked />
      </Layout>
    );
  }
  return children;
}

/** Before the first client: signing comes first. */
export function HipaaAgreementBanner() {
  const { business } = useCurrentBusiness();
  const { pathname } = useLocation();
  if (business?.agreement !== "first" || pathname === "/hipaa-agreement" || !business.permissions.includes("phi:write")) return null;
  return (
    <div className="alert alert-info no-print" role="region" aria-label="HIPAA agreement">
      <p style={{ margin: 0 }}>
        {business.role === "owner" ? (
          <>
            Before you add clients, read and sign the HIPAA agreement. <Link to="/hipaa-agreement">Read and sign</Link>
          </>
        ) : (
          "Clients can't be added yet: the owner needs to sign the HIPAA agreement first."
        )}
      </p>
    </div>
  );
}
