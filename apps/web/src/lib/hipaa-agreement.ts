import type { HipaaAgreementDoc, HipaaAgreementUs } from "@sas/core";
import { api } from "./api";

export interface SignedAgreement { doc: HipaaAgreementDoc; customer: string; name: string; title: string; us: HipaaAgreementUs; at: string }
export interface HipaaAgreementInfo {
  need: "first" | "now" | null;
  canSign: boolean;
  business: string;
  us: HipaaAgreementUs | null;
  doc: HipaaAgreementDoc | null;
  signed: SignedAgreement | null;
}
export interface HipaaAgreementAdmin { us: HipaaAgreementUs | null; signed: Array<SignedAgreement & { id: string }>; waiting: Array<{ id: string; name: string }> }

export const hipaaAgreementApi = {
  get: (b: string) => api<HipaaAgreementInfo>(`/api/businesses/${b}/hipaa-agreement`),
  sign: (b: string, body: { customer: string; name: string; title: string; agreed: true; version: string }) => api<{ signed: SignedAgreement; emailed: boolean }>(`/api/businesses/${b}/hipaa-agreement/sign`, { body }),
  admin: () => api<HipaaAgreementAdmin>("/api/platform/hipaa-agreement"),
  saveAdmin: (us: HipaaAgreementUs | null) => api<HipaaAgreementAdmin>("/api/platform/hipaa-agreement", { method: "PUT", body: { us } }),
};
