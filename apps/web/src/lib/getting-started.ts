import type { SetupStepId } from "@sas/core";
import { api } from "./api";

export interface GettingStartedState {
  hidden: boolean;
  steps: Array<{ id: SetupStepId; done: boolean; skipped: boolean }>;
}
export const gettingStarted = {
  get: (b: string) => api<GettingStartedState>(`/api/businesses/${b}/getting-started`),
  save: (b: string, body: { hidden?: boolean; skip?: { id: SetupStepId; on: boolean } }) => api<GettingStartedState>(`/api/businesses/${b}/getting-started`, { method: "PUT", body }),
};
/** Steps still to do: not done and not marked "I don't need this". */
export const stepsLeft = (s: GettingStartedState) => s.steps.filter((x) => !x.done && !x.skipped);
