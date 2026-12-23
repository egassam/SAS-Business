import { isAdult, type HealthHistory } from "@sas/core";
import type { PoolClient } from "pg";
import type { FieldCrypto } from "./crypto.js";

/** ok: 18 or older. minor: under 18. ask: no date of birth here yet. */
export type AgeState = "ok" | "ask" | "minor";

/**
 * Whether a client is an adult (owner, 2026-12-23). A person the team marked under 18 is. Otherwise the date of birth on their
 * newest signed health history or training form, or else the one they gave in the client portal. The birthday on the client's page has no year.
 */
export async function ageState(q: Pick<PoolClient, "query">, crypto: FieldCrypto, clientId: string, today: string): Promise<AgeState> {
  const r = (
    await q.query<{ birth_date_enc: string | null; minor: boolean; content_enc: string | null }>(
      `SELECT c.birth_date_enc, EXISTS (SELECT 1 FROM fitness_people p WHERE p.client_id = c.id AND p.minor) AS minor,
              (SELECT f.content_enc FROM intake_forms f WHERE f.client_id = c.id AND f.kind IN ('health_history','training') ORDER BY f.signed_at DESC LIMIT 1) AS content_enc
         FROM clients c WHERE c.id = $1`,
      [clientId],
    )
  ).rows[0];
  if (!r) return "ask";
  if (r.minor) return "minor";
  const signed = r.content_enc ? ((JSON.parse(crypto.decrypt(r.content_enc)) as HealthHistory).dateOfBirth ?? "") : "";
  const born = /^\d{4}-\d{2}-\d{2}$/.test(signed) ? signed : r.birth_date_enc ? crypto.decrypt(r.birth_date_enc) : "";
  return born ? (isAdult(born, today) ? "ok" : "minor") : "ask";
}
