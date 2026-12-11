import { api } from "./api";

/** The business's credit card surcharge: one rate, charged from a start date (QR checkout, invoice links, gift certificates online). */
export interface SurchargeSettings {
  bps: number;
  startsOn: string | null;
  today: string;
  chargingNow: boolean;
  /** What customers are told, or null when there is no surcharge. */
  notice: string | null;
  stripeConnected: boolean;
  business: string;
}

export const SURCHARGE_RATES = [0, 100, 200, 250, 275, 300] as const;

export const surcharge = {
  load: (b: string) => api<SurchargeSettings>(`/api/businesses/${b}/surcharge`),
  save: (b: string, body: { bps: number; startsOn: string | null }) =>
    api<{ bps: number; startsOn: string | null; chargingNow: boolean; notice: string | null }>(`/api/businesses/${b}/surcharge`, { method: "PUT", body }),
};

/** The date 30 days after `today` (YYYY-MM-DD): the earliest start after notifying Visa and Mastercard. */
export function thirtyDaysFrom(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 30);
  return d.toISOString().slice(0, 10);
}
