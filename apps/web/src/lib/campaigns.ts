import type { CampaignAudience } from "@sas/core";
import { api } from "./api";

export interface Campaign {
  id: string;
  state: "draft" | "sending" | "sent" | "cancelled";
  subject: string;
  body: string;
  buttonText: string;
  buttonUrl: string;
  audience: CampaignAudience;
  audienceDays: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  counts: { sent: number; failed: number; waiting: number; skipped: number };
}

export interface CampaignInput {
  subject: string;
  body: string;
  buttonText: string;
  buttonUrl: string;
  audience: CampaignAudience;
  audienceDays: number;
}

const b = (id: string) => `/api/businesses/${id}`;
export const campaigns = {
  settings: (id: string) => api<{ address: string; suggestedAddress: string; emailReady: boolean; fromAddress: string; bookingPath: string | null }>(`${b(id)}/campaign-settings`),
  saveSettings: (id: string, address: string) => api(`${b(id)}/campaign-settings`, { method: "PUT", body: { address } }),
  audience: (id: string, audience: string, days: number) => api<{ count: number; noEmail: number; saidNo: number }>(`${b(id)}/campaigns/audience?audience=${audience}&days=${days}`),
  list: (id: string) => api<{ campaigns: Campaign[] }>(`${b(id)}/campaigns`),
  get: (id: string, campaignId: string) => api<Campaign>(`${b(id)}/campaigns/${campaignId}`),
  create: (id: string, body: CampaignInput) => api<{ id: string }>(`${b(id)}/campaigns`, { body }),
  update: (id: string, campaignId: string, body: CampaignInput) => api(`${b(id)}/campaigns/${campaignId}`, { method: "PUT", body }),
  remove: (id: string, campaignId: string) => api(`${b(id)}/campaigns/${campaignId}`, { method: "DELETE" }),
  test: (id: string, campaignId: string, to: string, name: string) => api(`${b(id)}/campaigns/${campaignId}/test`, { body: { to, name } }),
  send: (id: string, campaignId: string) => api<{ ok: true; recipients: number }>(`${b(id)}/campaigns/${campaignId}/send`, { method: "POST" }),
  cancel: (id: string, campaignId: string) => api(`${b(id)}/campaigns/${campaignId}/cancel`, { method: "POST" }),
};
