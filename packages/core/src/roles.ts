/**
 * Role-based access control. HIPAA's "minimum necessary" rule: each role gets
 * only the permissions its job needs. Health information needs `phi:read`.
 */
export type Role = "owner" | "admin" | "manager" | "staff" | "bookkeeper";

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
};

export const ROLES = Object.keys(ROLE_PERMISSIONS) as Role[];

export function isRole(value: string): value is Role {
  return value in ROLE_PERMISSIONS;
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
