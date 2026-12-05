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
  ["AZ", "Arizona", "ready", "Arizona income tax is a percentage of pay the employee picks on Form A-4 (2.0% without one)."], ["AR", "Arkansas"], ["CA", "California", "ready", "California income tax is withheld from the employee's DE 4, and state disability insurance (SDI, 1.3%) is taken out of all pay."], ["CO", "Colorado"], ["CT", "Connecticut", "ready", "Connecticut income tax (2% to 6.99%) is withheld by the withholding code on the employee's CT-W4 (6.99% without one)."], ["DE", "Delaware"],
  ["DC", "District of Columbia"], ["FL", "Florida", "ready", NO_INCOME_TAX], ["GA", "Georgia", "ready", "Georgia income tax is withheld from the employee's Form G-4, at the 4.99% rate for pay dates from May 11, 2026."], ["HI", "Hawaii", "ready", "Hawaii income tax (1.4% to 7.9%) is withheld from the employee's HW-4. Hawaii temporary disability insurance (TDI) isn't in the app yet."], ["ID", "Idaho", "ready", "Idaho income tax (5.3%) is withheld from the employee's ID W-4, for pay dates from July 23, 2026."],
  ["IL", "Illinois", "ready", "Illinois income tax (4.95%) is withheld from the employee's IL-W-4 allowances."], ["IN", "Indiana", "ready", "Indiana income tax (2.95%) and county income tax (0.5% to 3%, by the county the person lived in, or worked in, on January 1) are withheld from the employee's WH-4."], ["IA", "Iowa", "ready", "Iowa income tax is withheld from the employee's IA W-4 (3.8% after the standard deduction and allowances)."], ["KS", "Kansas", "ready", "Kansas income tax (5.2% and 5.58%) is withheld from the employee's K-4."], ["KY", "Kentucky"], ["LA", "Louisiana", "ready", "Louisiana income tax (3.09%) is withheld from the employee's L-4."], ["ME", "Maine"],
  ["MD", "Maryland"], ["MA", "Massachusetts", "ready", "Massachusetts income tax (5%) is withheld from the employee's M-4, and the employee's share of paid family and medical leave (PFML, 0.46%) is taken out of pay."], ["MI", "Michigan", "ready", "Michigan income tax (4.25%) is withheld from the employee's MI-W4. City income tax (Detroit and other cities) isn't in the app yet."], ["MN", "Minnesota", "ready", "Minnesota income tax (5.35% to 9.85%) is withheld from the employee's W-4MN. Minnesota Paid Leave premiums (from 2026) aren't in the app yet: the business pays them through Minnesota's paid leave system, and the app doesn't take an employee share out of pay."], ["MS", "Mississippi", "ready", "Mississippi income tax (4% of income over $10,000 a year) is withheld from the employee's Form 89-350."], ["MO", "Missouri", "ready", "Missouri income tax (2% to 4.7%) is withheld from the employee's MO W-4. City earnings taxes (Kansas City and St. Louis, 1%) aren't in the app yet."],
  ["MT", "Montana", "ready", "Montana income tax (4.7% and 5.65%) is withheld from the employee's MW-4."], ["NE", "Nebraska", "ready", "Nebraska income tax (2.26% to 4.60% in 2026) is withheld from the employee's W-4N. A business with more than 24 employees must withhold at least 1.5% of wages unless the employee documents less; the app doesn't apply that minimum yet."], ["NV", "Nevada", "ready", NO_INCOME_TAX], ["NH", "New Hampshire", "ready", NO_INCOME_TAX],
  ["NJ", "New Jersey", "ready", "New Jersey income tax is withheld from the employee's NJ-W4, and workers pay unemployment (UI/WF/SWF), disability (DI) and family leave (FLI) insurance."], ["NM", "New Mexico", "ready", "New Mexico income tax (1.5% to 5.9%) is withheld by the W-4's filing status; New Mexico has no state form, but an employee may give a New Mexico copy of the W-4 for a different status or an extra amount."], ["NY", "New York", "ready", "New York income tax is withheld from the employee's IT-2104, plus New York City or Yonkers tax where they apply, disability (DBL) and paid family leave."], ["NC", "North Carolina", "ready", "North Carolina income tax (3.99%, withheld at 4.09%) is withheld from the employee's NC-4."], ["ND", "North Dakota", "ready", "North Dakota income tax (1.95% and 2.5%) is withheld from the employee's federal W-4; there is no separate state form."], ["OH", "Ohio"],
  ["OK", "Oklahoma", "ready", "Oklahoma income tax (2.5% to 4.5%) is withheld from the employee's OK-W-4."], ["OR", "Oregon", "ready", "Oregon income tax is withheld from the employee's OR-W-4, and the statewide transit tax (0.1%) and the employee's Paid Leave Oregon share (0.6%) are taken out of pay. The employer's own Paid Leave share (40%, for businesses with 25 or more employees) and the TriMet and Lane transit taxes, which the employer pays, aren't in the app yet."], ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina", "ready", "South Carolina income tax is withheld from the employee's SC W-4 (3% and 6% in 2026; 1.99% and 5.21% in 2027)."],
  ["SD", "South Dakota", "ready", NO_INCOME_TAX], ["TN", "Tennessee", "ready", NO_INCOME_TAX], ["TX", "Texas", "ready", NO_INCOME_TAX],
  ["UT", "Utah", "ready", "Utah income tax is withheld from the federal W-4's filing status, with Utah's own schedules."], ["VT", "Vermont", "ready", "Vermont income tax (3.35% to 8.75%) is withheld from the employee's W-4VT (or the federal W-4). The 0.44% Child Care Contribution is the business's own payroll tax, paid with withholding; the app doesn't figure it yet."], ["VA", "Virginia", "ready", "Virginia income tax is withheld from the employee's VA-4 exemptions."], ["WA", "Washington", "not_yet", "Washington has no income tax, but employees pay paid family leave and long-term care premiums. Those aren't in the app yet."],
  ["WV", "West Virginia", "ready", "West Virginia income tax (2.11% to 4.58%, after the 2026 rate cut) is withheld from the employee's IT-104."], ["WI", "Wisconsin", "ready", "Wisconsin income tax (3.54% to 7.65%) is withheld from the employee's WT-4."], ["WY", "Wyoming", "ready", NO_INCOME_TAX],
].map(([code, name, status, note]) => ({ code: code!, name: name!, status: (status ?? "not_yet") as PayrollState["status"], note: note ?? NOT_YET }));

export const PAYROLL_STATE_CODES = PAYROLL_STATES.map((s) => s.code);
export const payrollState = (code: string) => PAYROLL_STATES.find((s) => s.code === code) ?? null;
