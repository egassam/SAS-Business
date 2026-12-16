/**
 * Role-based access control. HIPAA's "minimum necessary" rule: each role gets
 * only the permissions its job needs. Health information needs `phi:read`.
 */
export type Role = "owner" | "admin" | "manager" | "staff" | "bookkeeper" | "accountant" | "front_desk";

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
  | "notes:write"
  /** Payroll: employees' Social Security numbers, pay and tax details. */
  | "payroll:manage"
  /** Review and approve the payroll tax tables (no employee records). For the owner and their accountant (bookkeeper). */
  | "payroll:taxes"
  /** Software company module: subscribers, customer accounts and their payments. For the owner and their bookkeeper. */
  | "software:read";

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: [
    "business:manage", "members:manage", "audit:read", "phi:read", "phi:write",
    "schedule:read", "schedule:write", "sales:write", "finance:read", "finance:write",
    "marketing:write", "ai:use", "notes:write", "payroll:manage", "payroll:taxes", "software:read",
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
  bookkeeper: ["finance:read", "finance:write", "ai:use", "payroll:taxes", "software:read"],
  // Accountant (Replace QuickBooks part 7, owner 2026-12-16): looks only. Every report, the books, bank
  // lines, bills, assets, loans and downloads; changes nothing; never client names or health information.
  accountant: ["finance:read", "software:read"],
  // Front desk: books, reminds and checks out for every provider. After signing the
  // confidentiality agreement they see every client's name and contact, never notes or forms.
  front_desk: ["phi:read", "phi:write", "schedule:read", "schedule:write", "sales:write", "ai:use"],
};

/** Roles that are not providers (never booked with, never a client's provider). */
export const NON_PROVIDER_ROLES: readonly Role[] = ["bookkeeper", "accountant", "front_desk"];

/**
 * The default confidentiality agreement for front desk staff, with the business's name in it.
 * Covers the usual parts of a HIPAA workforce confidentiality agreement; the practice should have it checked.
 */
export function defaultStaffAgreement(business: string): string {
  const b = business.trim() || "the practice";
  return [
    `CONFIDENTIALITY AGREEMENT: ${b}`,
    `This agreement is between ${b} ("the practice") and me, a member of its workforce. I will have access to confidential information as part of my job, and I agree to the following.`,
    `1. What is confidential. Confidential information includes anything about a client: their name, address, phone number, email, date of birth, appointments, payments, insurance, health history, treatment and notes, in any form (on screen, on paper, spoken or remembered). It also includes the practice's business records, passwords and security information. Client health information is protected by federal law (HIPAA) and by state law.`,
    `2. Minimum necessary. I will look at, use and share only the information I need to do my job at ${b}: scheduling, reminders, intake forms, check-in, checkout and payments. I will not look up information about anyone out of curiosity, including family, friends, coworkers, public figures or myself.`,
    `3. Clinical information. I will not try to see SOAP notes, health history answers or other clinical details. If I see them by accident, I will not use or repeat them, and I will tell the owner.`,
    `4. Sharing. I will not share confidential information with anyone, inside or outside work, unless my job requires it and it is allowed by the practice's policies. This includes conversations, texts, phone photos, email and social media. I will not discuss clients where others can overhear.`,
    `5. Security. I will keep my sign-in, password, PIN and two-step code private and never let anyone else use my account. I will lock or sign out when I step away, keep devices with client information secure, and not copy client information to personal devices, personal email or outside apps.`,
    `6. Reporting. I will tell the owner of ${b} right away if I see, send, lose or disclose client information by mistake, if I think someone else has, or if a device or password may have been lost or stolen.`,
    `7. Monitoring. I understand that what I do in No SAS Business is recorded and may be reviewed at any time, and that I have no expectation of privacy in that use.`,
    `8. Consequences. I understand that breaking this agreement can lead to discipline up to and including dismissal, and may lead to civil and criminal penalties under HIPAA and state law.`,
    `9. After I leave. My duty to keep information confidential continues after my work with ${b} ends. When I leave, I will return or destroy any client information I have and will no longer access the practice's systems.`,
    `By typing my name below, I confirm that I have read and understood this agreement, that I have had the chance to ask questions, and that I agree to follow it.`,
  ].join("\n\n");
}

/** The default wording with a placeholder name (kept for older callers and tests). */
export const DEFAULT_STAFF_AGREEMENT = defaultStaffAgreement("the practice");

export const ROLES = Object.keys(ROLE_PERMISSIONS) as Role[];

export function isRole(value: string): value is Role {
  return value in ROLE_PERMISSIONS;
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
