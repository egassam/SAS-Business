import type { AutoEmailKind, AutoEmailSetting } from "@sas/core";
import { api } from "./api";

export interface AutoEmail extends AutoEmailSetting {
  sentLast30Days: number;
  failedLast30Days: number;
}

const b = (id: string) => `/api/businesses/${id}/auto-emails`;
export const autoEmails = {
  list: (id: string) => api<{ emails: AutoEmail[] }>(b(id)),
  save: (id: string, s: AutoEmailSetting) => api(`${b(id)}/${s.kind}`, { method: "PUT", body: s }),
  test: (id: string, kind: AutoEmailKind, to: string) => api(`${b(id)}/${kind}/test`, { body: { to } }),
};
