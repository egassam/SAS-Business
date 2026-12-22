import type { CampaignAudience } from "@sas/core";
import { api, apiInBackground } from "./api";

export interface Campaign {
  id: string;
  state: "draft" | "scheduled" | "sending" | "sent" | "cancelled";
  subject: string;
  body: string;
  buttonText: string;
  buttonUrl: string;
  audience: CampaignAudience;
  audienceDays: number;
  createdAt: string;
  /** When it goes out by itself, once scheduled. */
  scheduledFor: string | null;
  /** A scheduled campaign that's waiting for email to be set up, or found nobody to send to. */
  problem: "email_off" | "nobody" | null;
  startedAt: string | null;
  finishedAt: string | null;
  counts: { sent: number; failed: number; waiting: number; skipped: number };
}

/** One person on a campaign's report. */
export interface CampaignPerson {
  clientId: string;
  name: string;
  status: "sending" | "sent" | "failed" | "skipped";
  /** Why skipped ("said_no", "limit", "stopped"), or what went wrong. */
  reason: string | null;
  sentAt: string | null;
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
  settings: (id: string) => api<{ address: string; weeklyCap: number | null; suggestedAddress: string; emailReady: boolean; fromAddress: string; bookingPath: string | null }>(`${b(id)}/campaign-settings`),
  saveSettings: (id: string, address: string) => api(`${b(id)}/campaign-settings`, { method: "PUT", body: { address } }),
  saveLimit: (id: string, weeklyCap: number | null) => api(`${b(id)}/campaign-settings/limit`, { method: "PUT", body: { weeklyCap } }),
  recipients: (id: string, campaignId: string) => api<{ people: CampaignPerson[] }>(`${b(id)}/campaigns/${campaignId}/recipients`),
  schedule: (id: string, campaignId: string, at: { date: string; minute: number }) => api<{ ok: true; scheduledFor: string }>(`${b(id)}/campaigns/${campaignId}/send`, { method: "POST", body: at }),
  audience: (id: string, audience: string, days: number) => api<{ count: number; noEmail: number; saidNo: number; limited: number }>(`${b(id)}/campaigns/audience?audience=${audience}&days=${days}`),
  list: (id: string) => api<{ campaigns: Campaign[] }>(`${b(id)}/campaigns`),
  get: (id: string, campaignId: string) => api<Campaign>(`${b(id)}/campaigns/${campaignId}`),
  /** Checked by a timer. */
  watch: (id: string, campaignId: string) => apiInBackground<Campaign>(`${b(id)}/campaigns/${campaignId}`),
  create: (id: string, body: CampaignInput) => api<{ id: string }>(`${b(id)}/campaigns`, { body }),
  update: (id: string, campaignId: string, body: CampaignInput) => api(`${b(id)}/campaigns/${campaignId}`, { method: "PUT", body }),
  remove: (id: string, campaignId: string) => api(`${b(id)}/campaigns/${campaignId}`, { method: "DELETE" }),
  test: (id: string, campaignId: string, to: string, name: string) => api(`${b(id)}/campaigns/${campaignId}/test`, { body: { to, name } }),
  send: (id: string, campaignId: string) => api<{ ok: true; recipients: number }>(`${b(id)}/campaigns/${campaignId}/send`, { method: "POST" }),
  cancel: (id: string, campaignId: string) => api(`${b(id)}/campaigns/${campaignId}/cancel`, { method: "POST" }),
};
