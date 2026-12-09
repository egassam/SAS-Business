import type { Db } from "./db.js";

/**
 * Whether a client owes a no-show or late-cancel charge. While one is owed, the client
 * can't be booked again (online or by staff) until it is paid or waived (owner, 2026-12-09).
 */
export async function owesFee(db: Db, businessId: string, clientId: string): Promise<boolean> {
  return (await db.query("SELECT 1 FROM visit_outcomes WHERE business_id = $1 AND client_id = $2 AND fee_status = 'owed' LIMIT 1", [businessId, clientId])).rowCount! > 0;
}
