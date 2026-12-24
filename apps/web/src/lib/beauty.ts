import type { PatchTest, PatchTestStatus } from "@sas/core";
import { api } from "./api";

/** Lash, brow, waxing and tanning (owner, 2026-12-24). */
export interface BeautySettings { consentText: string; defaultConsentText: string; patchTestMonths: number; services: Array<{ id: string; name: string; patchTest: boolean }> }
export interface ClientPatch { months: number; today: string; status: PatchTestStatus; /** Left out for the front desk. */ test: (PatchTest & { until: string }) | null }

const at = (b: string) => `/api/businesses/${b}`;
export const beauty = {
  settings: (b: string) => api<BeautySettings>(`${at(b)}/beauty/settings`),
  save: (b: string, body: { consentText: string; patchTestMonths: number }) => api(`${at(b)}/beauty/settings`, { method: "PUT", body }),
  patchTest: (b: string, clientId: string) => api<ClientPatch>(`${at(b)}/clients/${clientId}/patch-test`),
  setPatchTest: (b: string, clientId: string, date: string | null, reacted = false) => api<ClientPatch>(`${at(b)}/clients/${clientId}/patch-test`, { method: "PUT", body: { date, reacted } }),
};
