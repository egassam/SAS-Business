import { MODULES, TEMPLATES, getTemplate, type ModuleId } from "@sas/core";

export { MODULES, TEMPLATES, getTemplate };
export type { ModuleId };

export const MODULE_ICONS: Record<ModuleId, string> = {
  scheduling: "📅",
  marketing: "📣",
  pos: "🧾",
  retention: "💬",
  accounting: "📊",
  software: "💻",
};
