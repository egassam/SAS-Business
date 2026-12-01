import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import type { AgreementInfo } from "../pages/AgreementPage";

/** Front desk: a reminder to sign the confidentiality agreement (no client details show until then). */
export function AgreementPrompt() {
  const { business } = useCurrentBusiness();
  const [info, setInfo] = useState<AgreementInfo | null>(null);
  useEffect(() => {
    if (business) api<AgreementInfo>(`/api/businesses/${business.id}/agreement`).then(setInfo).catch(() => setInfo(null));
  }, [business]);
  if (!info?.required || info.signedAt) return null;
  return (
    <div className="alert alert-caution">
      <strong>Sign the confidentiality agreement first.</strong> Client names, contact details and the schedule show after you sign.{" "}
      <Link to="/agreement">Read and sign it</Link>
    </div>
  );
}
