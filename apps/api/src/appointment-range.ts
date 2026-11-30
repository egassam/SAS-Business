/**
 * SQL condition: the appointment can have a visit on or after the date in
 * parameter `$n`. Skips one-time visits before that date and repeating series
 * that ended (by an end date) before it, so a business's past appointments are
 * not loaded and expanded every time a range of dates is shown or checked.
 * Series that end after a number of visits, or never, are always included.
 * Callers pass one day before the range they need, because a visit that starts
 * late in the evening can run past midnight into the next day.
 */
export function mayOccurOnOrAfter(alias: string, n: number): string {
  const a = alias ? `${alias}.` : "";
  return `((${a}recurrence IS NULL AND ${a}start_date >= $${n})
        OR (${a}recurrence IS NOT NULL AND (${a}recurrence->'end'->>'type' IS DISTINCT FROM 'until' OR ${a}recurrence->'end'->>'date' >= $${n})))`;
}
