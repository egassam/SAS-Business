import { api, type BrandPalette } from "./api";

export type TeamRole = "owner" | "admin" | "manager" | "staff" | "bookkeeper" | "accountant" | "front_desk";

export interface TeamMember {
  userId: string;
  name: string;
  email: string;
  role: TeamRole;
  specialty: string | null;
  joinedAt: string;
  isYou: boolean;
  agreementSignedAt: string | null;
}

export interface TeamInvite {
  id: string;
  email: string;
  name: string;
  role: TeamRole;
  specialty: string | null;
  expiresAt: string;
  /** They made an account with this email but never finished joining. */
  signUpStartedAt: string | null;
}

export interface InviteInfo {
  business: string;
  palette: BrandPalette | null;
  logoDataUrl: string | null;
  email: string;
  name: string;
  role: TeamRole;
  specialtyTitle: string | null;
}

export const ROLE_LABELS: Record<TeamRole, string> = {
  owner: "Owner",
  admin: "Admin (settings and the team; their own clients only)",
  manager: "Manager (schedule, sales and reports; their own clients only)",
  staff: "Staff (their own clients, schedule and notes; checkout)",
  bookkeeper: "Bookkeeper (money and reports only, no client details)",
  accountant: "Accountant (looks only: reports, the books and downloads; changes nothing; no client details)",
  front_desk: "Front desk (books and checks out for everyone; names and contact only, after signing the confidentiality agreement)",
};
export const ROLE_SHORT: Record<TeamRole, string> = { owner: "Owner", admin: "Admin", manager: "Manager", staff: "Staff", bookkeeper: "Bookkeeper", accountant: "Accountant", front_desk: "Front desk" };

const b = (id: string) => `/api/businesses/${id}`;

export const team = {
  list: (businessId: string) => api<{ members: TeamMember[]; invites: TeamInvite[] }>(`${b(businessId)}/team`),
  invite: (businessId: string, body: { name: string; email: string; /** "owner" only in the practice business. */ role: TeamRole; specialty: string | null; emailTo?: { base: string } }) =>
    api<{ id: string; token: string; expiresAt: string; servicesAdded: number; emailed: boolean }>(`${b(businessId)}/team/invites`, { body }),
  cancelInvite: (businessId: string, inviteId: string) => api(`${b(businessId)}/team/invites/${inviteId}/cancel`, { body: {} }),
  removeUnfinished: (businessId: string, inviteId: string) => api(`${b(businessId)}/team/invites/${inviteId}/remove-unfinished`, { body: {} }),
  update: (businessId: string, userId: string, body: { role: TeamRole; specialty: string | null }) =>
    api<{ ok: true; servicesAdded: number }>(`${b(businessId)}/team/members/${userId}`, { method: "PUT", body }),
  remove: (businessId: string, userId: string) => api(`${b(businessId)}/team/members/${userId}`, { method: "DELETE" }),
  open: (token: string) => api<InviteInfo>("/api/team/invite/open", { body: { token } }),
  accept: (token: string) => api<{ ok: true; businessId: string }>("/api/team/invite/accept", { body: { token } }),
};

/** The join page's address for a token (kept after "#", never sent to the server). */
export const joinLink = (token: string) => `${window.location.origin}/join#${token}`;
