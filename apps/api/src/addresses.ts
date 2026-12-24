import type { PoolClient } from "pg";
import { addressLine, sameAddress, visitWhereText, type ServicePlace } from "@sas/core";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { businessAddress } from "./visit-calendar.js";

/** Job addresses (owner, 2026-12-24): each client's places, and which one a visit is at. */
type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

/** SQL: business `b` uses job addresses. */
export const addressesOnSql = (b: string): string => `NOT 'job_addresses' = ANY(${b}.menu_off)`;
export const addressesOn = async (db: Q, businessId: string): Promise<boolean> =>
  !!(await db.query(`SELECT 1 FROM businesses b WHERE b.id = $1 AND ${addressesOnSql("b")}`, [businessId])).rowCount;

export const MAX_ADDRESSES = 30;

export interface AddressRow { id: string; label_enc: string; address_enc: string; access_notes_enc: string | null; is_main: boolean }

export const addressRows = async (db: Q, clientId: string): Promise<AddressRow[]> =>
  (await db.query<AddressRow>("SELECT id, label_enc, address_enc, access_notes_enc, is_main FROM client_addresses WHERE client_id = $1 AND archived_at IS NULL ORDER BY is_main DESC, created_at", [clientId])).rows;

/** The client's main address, or null: what a visit gets when nobody chose one. */
export const mainAddress = async (db: Q, clientId: string): Promise<string | null> =>
  (await db.query<{ id: string }>("SELECT id FROM client_addresses WHERE client_id = $1 AND is_main", [clientId])).rows[0]?.id ?? null;

/** The address as the client's own, reused when they already have it. The first one is the main one. */
export async function findOrAddAddress(q: Q, crypto: FieldCrypto, v: { businessId: string; clientId: string; address: string; label: string; userId: string | null }): Promise<{ id: string; added: boolean }> {
  const rows = await addressRows(q, v.clientId);
  const have = rows.find((r) => sameAddress(crypto.decrypt(r.address_enc), v.address));
  if (have) return { id: have.id, added: false };
  if (rows.length >= MAX_ADDRESSES) throw new HttpError(409, "too_many", "This client has too many addresses. Take one off their page first.");
  const id = (
    await q.query<{ id: string }>(
      `INSERT INTO client_addresses (business_id, client_id, label_enc, address_enc, is_main, created_by)
       VALUES ($1,$2,$3,$4, NOT EXISTS (SELECT 1 FROM client_addresses WHERE client_id = $2 AND is_main), $5) RETURNING id`,
      [v.businessId, v.clientId, crypto.encrypt(v.label), crypto.encrypt(v.address.trim()), v.userId],
    )
  ).rows[0]!.id;
  return { id, added: true };
}

/** The address of the job, on one line (never the access notes); null when the visit has none or the part is off. */
export async function visitAddress(db: Q, crypto: FieldCrypto, appointmentId: string): Promise<string | null> {
  const r = (
    await db.query<{ address_enc: string }>(`SELECT ca.address_enc FROM appointments a JOIN client_addresses ca ON ca.id = a.address_id JOIN businesses b ON b.id = a.business_id WHERE a.id = $1 AND ${addressesOnSql("b")}`, [appointmentId])
  ).rows[0];
  return r ? addressLine(crypto.decrypt(r.address_enc)) : null;
}

/** Where a service happens; the client's address when there's no service. Only means something where the part is on. */
export const servicePlace = async (db: Q, serviceId: string | null | undefined): Promise<ServicePlace> =>
  (serviceId && (await db.query<{ place: ServicePlace }>("SELECT place FROM services WHERE id = $1", [serviceId])).rows[0]?.place) || "client";

/** Where a visit is, for the client's emails and calendars: the job's address, the business's, or "By phone or video". Null when there's nothing to say or the part is off. */
export async function visitWhere(db: Q, crypto: FieldCrypto, appointmentId: string): Promise<string | null> {
  const r = (
    await db.query<{ place: ServicePlace; business_id: string; business: string; address_enc: string | null }>(
      `SELECT a.place, a.business_id, COALESCE(NULLIF(b.display_name, ''), b.name) AS business, ca.address_enc FROM appointments a JOIN businesses b ON b.id = a.business_id LEFT JOIN client_addresses ca ON ca.id = a.address_id
        WHERE a.id = $1 AND ${addressesOnSql("b")}`,
      [appointmentId],
    )
  ).rows[0];
  if (!r) return null;
  return visitWhereText({ place: r.place, address: r.address_enc ? crypto.decrypt(r.address_enc) : null, business: r.business, businessAddress: r.place === "business" ? await businessAddress(db, r.business_id) : null });
}

/** Checks that the address is this client's and still on their list. */
export async function requireAddress(db: Q, clientId: string, addressId: string): Promise<void> {
  if (!(await db.query("SELECT 1 FROM client_addresses WHERE id = $1 AND client_id = $2 AND archived_at IS NULL", [addressId, clientId])).rowCount) throw new HttpError(400, "invalid_input", "Choose one of this client's addresses.");
}
