import type { PoolClient } from "pg";
import type { HipaaAgreementDoc, HipaaAgreementUs } from "@sas/core";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * The HIPAA agreement (BAA) a customer signs with No SAS Business (owner, 2026-12-24): a business where HIPAA applies signs
 * before its first client goes in; one that already has clients is asked the next time its owner opens the app, and its team
 * keeps working meanwhile. Nobody is asked until our side is filled in on the admin page. Never for No SAS Business's own
 * businesses (its own and the never-billed one are the same owner) or the practice business.
 */
type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

/** What a signature keeps (encrypted). */
export interface SignedAgreement { doc: HipaaAgreementDoc; customer: string; name: string; title: string; us: HipaaAgreementUs }

/** "first": before the first client. "now": clients are already in, so the owner is asked right away. Null: nothing to sign. */
export type AgreementNeed = "first" | "now" | null;

export async function agreementNeed(db: Q, businessId: string): Promise<AgreementNeed> {
  const r = (
    await db.query<{ clients: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM clients c WHERE c.business_id = b.id) AS clients FROM businesses b
        WHERE b.id = $1 AND b.hipaa AND NOT b.is_platform AND b.plan_status NOT IN ('comped', 'practice')
          -- Nor one owned by whoever owns No SAS Business: nobody signs with themselves.
          AND NOT EXISTS (SELECT 1 FROM memberships m JOIN memberships o ON o.user_id = m.user_id AND o.role = 'owner' JOIN businesses p ON p.id = o.business_id
                           WHERE m.business_id = b.id AND m.role = 'owner' AND p.closed_at IS NULL AND (p.is_platform OR p.plan_status = 'comped'))
          AND EXISTS (SELECT 1 FROM platform_settings WHERE hipaa_agreement_enc IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM hipaa_agreements h WHERE h.business_id = b.id)`,
      [businessId],
    )
  ).rows[0];
  return r ? (r.clients ? "now" : "first") : null;
}

/** For the app's screens: what's needed, or that it's signed. */
export async function agreementState(db: Q, businessId: string): Promise<AgreementNeed | "signed"> {
  const need = await agreementNeed(db, businessId);
  if (need) return need;
  return (await db.query("SELECT 1 FROM hipaa_agreements WHERE business_id = $1 LIMIT 1", [businessId])).rowCount ? "signed" : null;
}

/** Before a client is added by the team: the agreement must be signed first. */
export async function requireAgreement(db: Q, businessId: string): Promise<void> {
  if ((await agreementNeed(db, businessId)) === "first") {
    throw new HttpError(409, "hipaa_agreement", "The owner needs to sign the HIPAA agreement before clients are added. It's in More, HIPAA agreement.");
  }
}

/** The same for the public pages (booking, classes, joining), which don't say why. */
export async function requireOpenToClients(db: Q, businessId: string): Promise<void> {
  if ((await agreementNeed(db, businessId)) === "first") throw new HttpError(404, "not_found", "This page isn't open yet. Please contact the business.");
}

export async function agreementUs(db: Q, crypto: FieldCrypto): Promise<HipaaAgreementUs | null> {
  const enc = (await db.query<{ e: string | null }>("SELECT hipaa_agreement_enc AS e FROM platform_settings")).rows[0]?.e;
  return enc ? (JSON.parse(crypto.decrypt(enc)) as HipaaAgreementUs) : null;
}
