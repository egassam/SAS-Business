/**
 * Role-based access control. HIPAA's "minimum necessary" rule: each role gets
 * only the permissions its job needs. Health information needs `phi:read`.
 */
export type Role = "owner" | "admin" | "manager" | "staff" | "bookkeeper" | "front_desk";

export type Permission =
  | "business:manage"
  | "members:manage"
  | "audit:read"
  | "phi:read"
  | "phi:write"
  | "schedule:read"
  | "schedule:write"
  | "sales:write"
  | "finance:read"
  | "finance:write"
  | "marketing:write"
  | "ai:use"
  /** Write and sign clinical (SOAP) notes. */
  | "notes:write";

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: [
    "business:manage", "members:manage", "audit:read", "phi:read", "phi:write",
    "schedule:read", "schedule:write", "sales:write", "finance:read", "finance:write",
    "marketing:write", "ai:use", "notes:write",
  ],
  admin: [
    "members:manage", "audit:read", "phi:read", "phi:write", "schedule:read",
    "schedule:write", "sales:write", "finance:read", "marketing:write", "ai:use", "notes:write",
  ],
  manager: [
    "phi:read", "phi:write", "schedule:read", "schedule:write", "sales:write",
    "finance:read", "marketing:write", "ai:use", "notes:write",
  ],
  // Staff add and edit their own clients (each provider sees only their own clients, see client_access).
  staff: ["phi:read", "phi:write", "schedule:read", "schedule:write", "sales:write", "ai:use", "notes:write"],
  bookkeeper: ["finance:read", "finance:write", "ai:use"],
  // Front desk: books, reminds and checks out for every provider. After signing the
  // confidentiality agreement they see every client's name and contact, never notes or forms.
  front_desk: ["phi:read", "phi:write", "schedule:read", "schedule:write", "sales:write"],
};

/** Roles that are not providers (never booked with, never a client's provider). */
export const NON_PROVIDER_ROLES: readonly Role[] = ["bookkeeper", "front_desk"];

export const DEFAULT_STAFF_AGREEMENT = [
  "I will keep all client information confidential. I will look at and use only what I need for my job: scheduling, reminders, forms, check-in and payments.",
  "I will not look at, copy, share or talk about any client's information except as my job requires, inside or outside work, including on social media.",
  "I will not try to see clinical information such as SOAP notes, health history or form answers.",
  "I will keep my sign-in, password and devices secure, lock or sign out when I step away, and never let anyone else use my account.",
  "I will tell the owner right away if I see, send or lose client information by mistake, or if I think someone else did.",
  "I understand that everything I do in SAS Business is recorded, and that misusing client information can lead to dismissal and to legal penalties. These promises continue after I stop working here.",
].join("\n\n");

export const ROLES = Object.keys(ROLE_PERMISSIONS) as Role[];

export function isRole(value: string): value is Role {
  return value in ROLE_PERMISSIONS;
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
