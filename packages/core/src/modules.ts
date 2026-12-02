/**
 * Module registry. Every feature area of No SAS Business is a module that plugs
 * into the shared core. A business turns modules on according to its template.
 */
export type ModuleId =
  | "scheduling"
  | "marketing"
  | "pos"
  | "retention"
  | "accounting";

export type ModuleStatus = "planned" | "in-development" | "available";

export interface ModuleDefinition {
  id: ModuleId;
  name: string;
  summary: string;
  status: ModuleStatus;
  /** True when the module can store protected health information (PHI). */
  handlesPhi: boolean;
}

export const MODULES: Record<ModuleId, ModuleDefinition> = {
  scheduling: {
    id: "scheduling",
    name: "Scheduling",
    summary: "Appointments, staff calendars, online booking and reminders.",
    status: "in-development",
    handlesPhi: true,
  },
  marketing: {
    id: "marketing",
    name: "Marketing & Ads",
    summary: "Design studio (social posts, flyers, business cards) and email campaigns; business page and post planner next.",
    status: "in-development",
    handlesPhi: false,
  },
  pos: {
    id: "pos",
    name: "Point of Sale",
    summary: "Checkout, products and services, payments and receipts.",
    status: "in-development",
    handlesPhi: true,
  },
  retention: {
    id: "retention",
    name: "Customer Retention",
    summary: "Follow-ups, loyalty, reviews and win-back campaigns.",
    status: "planned",
    handlesPhi: true,
  },
  accounting: {
    id: "accounting",
    name: "Accounting",
    summary: "Income, expenses, invoices and financial reports.",
    status: "in-development",
    handlesPhi: true,
  },
};

export const MODULE_IDS = Object.keys(MODULES) as ModuleId[];

export function isModuleId(value: string): value is ModuleId {
  return value in MODULES;
}
