/**
 * Payroll by state. A state is "ready" only when the app knows everything that
 * must be withheld from an employee who works there, from the state's own
 * publication for the year. Until then payroll is not run for that state: it
 * says so instead of guessing.
 *
 * Employer state unemployment (SUI) is the same everywhere: each state gives each
 * employer its own rate and the year's taxable wage base on a rate notice, and the
 * business enters both, so it works in every state from the start.
 */

export interface PayrollState {
  code: string;
  name: string;
  /** What the app can do for employees who work in this state. */
  status: "ready" | "not_yet";
  /** Why, in plain words, for the person running payroll. */
  note: string;
}

const NO_INCOME_TAX = "No state income tax is withheld, and nothing else is taken out of pay for the state.";
const NOT_YET = "State income tax for this state isn't in the app yet. It is being added from the state's own withholding tables.";

export const PAYROLL_STATES: readonly PayrollState[] = [
  ["AL", "Alabama"], ["AK", "Alaska", "not_yet", "Alaska has no income tax, but employees pay part of unemployment insurance. That isn't in the app yet."],
  ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"],
  ["DC", "District of Columbia"], ["FL", "Florida", "ready", NO_INCOME_TAX], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"],
  ["IL", "Illinois"], ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"],
  ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"],
  ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada", "ready", NO_INCOME_TAX], ["NH", "New Hampshire", "ready", NO_INCOME_TAX],
  ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"],
  ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"],
  ["SD", "South Dakota", "ready", NO_INCOME_TAX], ["TN", "Tennessee", "ready", NO_INCOME_TAX], ["TX", "Texas", "ready", NO_INCOME_TAX],
  ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington", "not_yet", "Washington has no income tax, but employees pay paid family leave and long-term care premiums. Those aren't in the app yet."],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming", "ready", NO_INCOME_TAX],
].map(([code, name, status, note]) => ({ code: code!, name: name!, status: (status ?? "not_yet") as PayrollState["status"], note: note ?? NOT_YET }));

export const PAYROLL_STATE_CODES = PAYROLL_STATES.map((s) => s.code);
export const payrollState = (code: string) => PAYROLL_STATES.find((s) => s.code === code) ?? null;

/** State income tax for one paycheck (cents). Only called for ready states; the ready ones so far withhold none. */
export function stateIncomeTax(code: string, _taxableCents: number): number | null {
  const s = payrollState(code);
  if (!s || s.status !== "ready") return null;
  return 0;
}
