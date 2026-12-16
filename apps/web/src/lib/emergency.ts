import { api } from "./api";

/** Emergency (break-glass) access: open another provider's client for a few hours, reviewed afterwards. */
export type EmergencyReason = "covering" | "urgent_care" | "client_request" | "other";

export const EMERGENCY_REASONS: Array<{ id: EmergencyReason; label: string }> = [
  { id: "covering", label: "I'm covering for the client's provider" },
  { id: "urgent_care", label: "The client needs care right now" },
  { id: "client_request", label: "The client asked, and their provider can't be reached" },
  { id: "other", label: "Another reason (write it below)" },
];

export const reasonLabel = (r: EmergencyReason) => EMERGENCY_REASONS.find((x) => x.id === r)?.label ?? r;

/** Only providers can use it (not the front desk or a bookkeeper). */
export const mayUseEmergency = (role: string | undefined, permissions: string[]) => permissions.includes("phi:read") && role !== "front_desk" && role !== "bookkeeper" && role !== "accountant";

export interface FoundClient {
  id: string;
  name: string;
  providers: string[];
}

export interface EmergencyUse {
  id: string;
  person: string;
  isYou: boolean;
  client: string;
  clientId: string | null;
  providers: string[];
  reason: EmergencyReason;
  note: string;
  startedAt: string;
  endsAt: string;
  open: boolean;
  views: number;
  review: "appropriate" | "follow_up" | null;
  reviewedAt: string | null;
  reviewer: string | null;
  canReview: boolean;
}

export const emergency = {
  find: (b: string, body: { query?: string; appointmentId?: string }) => api<{ clients: FoundClient[]; alreadyYours: boolean }>(`/api/businesses/${b}/emergency-access/find`, { body }),
  start: (b: string, body: { clientId: string; reason: EmergencyReason; note: string; confirm: true; password: string; code?: string }) =>
    api<{ id: string; clientId: string; expiresAt: string }>(`/api/businesses/${b}/emergency-access`, { body }),
  end: (b: string, id: string) => api(`/api/businesses/${b}/emergency-access/${id}/end`, { method: "POST" }),
  uses: (b: string) => api<{ hours: number; toReview: number; uses: EmergencyUse[] }>(`/api/businesses/${b}/emergency-access`),
  review: (b: string, id: string, review: "appropriate" | "follow_up") => api(`/api/businesses/${b}/emergency-access/${id}/review`, { body: { review } }),
};

export const EMERGENCY_HOURS = 4;
