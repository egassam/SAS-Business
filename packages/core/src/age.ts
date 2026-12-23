/** Whether someone is an adult, from their whole date of birth (owner, 2026-12-23: adults on a family plan book their own classes). */
export const ADULT_AGE = 18;

/** Why this can't be a date of birth (null: it can). Dates are YYYY-MM-DD. */
export function birthDateProblem(date: string, today: string): string | null {
  const real = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  return real && date >= "1900-01-01" && date <= today ? null : "Enter your date of birth.";
}

/** 18 or older on that day. Born on February 29: from March 1 in other years. */
export function isAdult(birthDate: string, today: string): boolean {
  return `${Number(birthDate.slice(0, 4)) + ADULT_AGE}${birthDate.slice(4)}` <= today;
}
