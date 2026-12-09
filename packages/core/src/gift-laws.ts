/**
 * Gift certificate expiration, by the state the business is in (owner, 2026-12-09: "It should just be
 * a standard built in for the state").
 *
 * Federal law (the CARD Act, Regulation E, 12 CFR 1005.20) sets the floor everywhere: no expiration
 * sooner than 5 years after the sale, and the date printed on the certificate. Some states ask for
 * longer; some forbid expiration altogether.
 *
 * Checked 2026-12-09 against two 50-state guides (giftronaut.com, updated 2026-11-22; purchy.ai,
 * 2026-05-09) and the Kansas statute. Where they disagreed or said nothing, the state is set to
 * "never expires", which is lawful everywhere: only an expiration date can break a state's law.
 * Review with an attorney before relying on a state's rule, and recheck yearly.
 */
import { PAYROLL_STATES } from "./payroll-states.js";

export interface GiftLaw {
  /** Years after the sale it expires; null when certificates sold there never expire. */
  years: number | null;
  /** The law it follows, in a few words. */
  law: string;
}

const FEDERAL: GiftLaw = { years: 5, law: "Federal minimum of 5 years (12 CFR 1005.20)" };
const never = (law: string): GiftLaw => ({ years: null, law });

/** Every state's rule. States not listed here follow the federal 5 years. */
const RULES: Record<string, GiftLaw> = {
  KS: { years: 5, law: "Kansas: not sooner than 5 years (K.S.A. 50-6,108)" },
  NY: { years: 9, law: "New York: not sooner than 9 years (Gen. Bus. Law 396-i)" },
  MA: { years: 7, law: "Massachusetts: not sooner than 7 years (M.G.L. c. 200A, 5D)" },
  ND: { years: 6, law: "North Dakota: not sooner than 6 years (N.D.C.C. ch. 51-29)" },
  AZ: never("Arizona does not allow expiration (A.R.S. 44-7402)"),
  CA: never("California does not allow expiration (Civ. Code 1749.5)"),
  CT: never("Connecticut does not allow expiration"),
  FL: never("Florida does not allow expiration (Fla. Stat. 501.95)"),
  ME: never("Maine does not allow expiration"),
  MN: never("Minnesota does not allow expiration (Minn. Stat. 325G.53)"),
  MT: never("Montana does not allow expiration"),
  NH: never("New Hampshire does not allow expiration on certificates of $250 or less (RSA 358-A:2)"),
  NJ: never("New Jersey: sources disagree, so certificates never expire (N.J.S.A. 56:8-110)"),
  OR: never("Oregon does not allow expiration (ORS 646A.276)"),
  RI: never("Rhode Island does not allow expiration (R.I.G.L. 6-13-12)"),
  VT: never("Vermont: sources disagree, so certificates never expire (8 V.S.A. 2702)"),
  WA: never("Washington does not allow expiration (RCW 19.240)"),
  HI: { years: 5, law: "Hawaii: not sooner than 5 years (HRS 481B-13)" },
  DC: never("District of Columbia: not confirmed, so certificates never expire"),
};

/** The states and DC, for choosing where the business is. */
export const US_STATES: ReadonlyArray<{ code: string; name: string }> = PAYROLL_STATES.map((s) => ({ code: s.code, name: s.name }));
export const US_STATE_CODES = US_STATES.map((s) => s.code);
export const stateName = (code: string | null | undefined): string | null => US_STATES.find((s) => s.code === code)?.name ?? null;

/** The rule for a business in `state`; with no state chosen yet, certificates never expire. */
export function giftLaw(state: string | null | undefined): GiftLaw {
  if (!state || !US_STATE_CODES.includes(state)) return never("No state chosen yet, so certificates never expire");
  return RULES[state] ?? { ...FEDERAL, law: `${stateName(state)}: federal minimum of 5 years (12 CFR 1005.20)` };
}

// ---- When gift certificate money counts as income -----------------------------------------

export const ACCOUNTING_BASES = ["cash", "accrual"] as const;
export type AccountingBasis = (typeof ACCOUNTING_BASES)[number];

/**
 * The day a certificate's unused money counts as income (YYYY-MM-DD), or null while it stays owed.
 * Cash basis: the day it is sold. Accrual basis: its last day, once it expires (owner, 2026-12-09: kept in a
 * long-term liability until used or expired; either way it becomes income). One that never expires stays owed
 * until it is used. Use before that day counts as income when used; use after it was already counted.
 */
export function giftIncomeDate(soldOn: string, basis: AccountingBasis, expiresOn: string | null): string | null {
  return basis === "cash" ? soldOn : expiresOn;
}

// ---- The owner's choice -----------------------------------------------------------------

/** What an owner can pick: 0 is never; the rest are years after purchase (federal law: at least 5). */
export const GIFT_EXPIRE_CHOICES = [0, 5, 6, 7, 8, 9, 10] as const;

/**
 * The years a certificate sold now lasts (null: never expires). `choice` is the owner's pick:
 * null follows the state's rule, 0 is never, otherwise that many years.
 */
export function giftExpireYears(state: string | null | undefined, choice: number | null | undefined): number | null {
  if (choice === null || choice === undefined) return giftLaw(state).years;
  return choice === 0 ? null : choice;
}

/**
 * A warning when the owner's pick doesn't match the state's rule (expiring where the state forbids it,
 * or sooner than its minimum). Null when it matches, or when it is longer than required or never.
 */
export function giftChoiceWarning(state: string | null | undefined, choice: number | null | undefined): string | null {
  if (!state || choice === null || choice === undefined || choice === 0) return null;
  const law = giftLaw(state);
  const name = stateName(state) ?? state;
  if (law.years === null) return `${name}'s rule in the app is that gift certificates never expire (${law.law}). Expiring them is your decision and your responsibility; check with your attorney.`;
  if (choice < law.years) return `${name} requires at least ${law.years} years (${law.law}). A shorter time is your decision and your responsibility; check with your attorney.`;
  return null;
}
