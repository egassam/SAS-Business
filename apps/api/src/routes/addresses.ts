import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACCESS_NOTES_MAX, ADDRESS_LABEL_MAX, addressProblem } from "@sas/core";
import { addressesOn, addressRows, MAX_ADDRESSES, requireAddress } from "../addresses.js";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership, type MembershipContext as Membership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { inTransaction } from "./scheduling.js";

/**
 * A client's job addresses (owner, 2026-12-24). The access notes (gate code, parking, a dog) are read only by the
 * owner and staff with a visit at that address; anyone else who takes bookings sees that there are some.
 */
export async function registerAddresses(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  type C = { Params: { id: string; clientId: string } };
  type A = { Params: { id: string; clientId: string; addressId: string } };
  const text = z.string().max(2000).superRefine((v, ctx) => {
    const problem = addressProblem(v);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
  const body = z.object({
    label: z.string().trim().min(1, "Give the address a name, such as Home.").max(ADDRESS_LABEL_MAX),
    address: text,
    /** Left out: the notes already there stay (someone who can't read them is changing the address). */
    accessNotes: z.string().trim().max(ACCESS_NOTES_MAX, `Keep the access notes under ${ACCESS_NOTES_MAX} letters.`).optional(),
    main: z.boolean().optional(),
  });

  async function member(req: Parameters<typeof requireMembership>[1], id: string, clientId: string, permission: "phi:read" | "phi:write"): Promise<Membership> {
    const m = await requireMembership(db, req, id, permission);
    await requireClient(db, m, clientId);
    if (!(await addressesOn(db, m.businessId))) throw new HttpError(404, "not_found");
    return m;
  }

  async function view(m: Membership, clientId: string) {
    const jobs = new Set(
      m.role === "owner" ? [] : (await db.query<{ id: string }>("SELECT DISTINCT address_id AS id FROM appointments WHERE client_id = $1 AND staff_user_id = $2 AND address_id IS NOT NULL AND cancelled_at IS NULL", [clientId, m.userId])).rows.map((r) => r.id),
    );
    return {
      addresses: (await addressRows(db, clientId)).map((r) => {
        const canRead = m.role === "owner" || jobs.has(r.id);
        return { id: r.id, label: crypto.decrypt(r.label_enc), address: crypto.decrypt(r.address_enc), main: r.is_main, accessNotes: canRead && r.access_notes_enc ? crypto.decrypt(r.access_notes_enc) : "", notesHidden: !canRead && r.access_notes_enc !== null };
      }),
    };
  }

  const audit = (req: { ip: string }, m: Membership, action: string, clientId: string, addressId?: string) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: addressId ? { addressId } : {} });

  app.get<C>("/api/businesses/:id/clients/:clientId/addresses", async (req) => {
    const m = await member(req, req.params.id, req.params.clientId, "phi:read");
    const out = await view(m, req.params.clientId);
    await audit(req, m, "client.addresses_view", req.params.clientId);
    return out;
  });

  app.post<C>("/api/businesses/:id/clients/:clientId/addresses", async (req, reply) => {
    const { clientId } = req.params;
    const m = await member(req, req.params.id, clientId, "phi:write");
    const b = body.parse(req.body);
    const id = await inTransaction(db, async (c) => {
      // One at a time for each client, so there's never two main ones.
      await c.query("SELECT 1 FROM clients WHERE id = $1 FOR UPDATE", [clientId]);
      const have = await addressRows(c, clientId);
      if (have.length >= MAX_ADDRESSES) throw new HttpError(409, "too_many", "This client has too many addresses. Take one off first.");
      const main = b.main === true || !have.some((a) => a.is_main);
      if (main) await c.query("UPDATE client_addresses SET is_main = false WHERE client_id = $1 AND is_main", [clientId]);
      return (
        await c.query<{ id: string }>("INSERT INTO client_addresses (business_id, client_id, label_enc, address_enc, access_notes_enc, is_main, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [
          m.businessId, clientId, crypto.encrypt(b.label), crypto.encrypt(b.address.trim()), b.accessNotes ? crypto.encrypt(b.accessNotes) : null, main, m.userId,
        ])
      ).rows[0]!.id;
    });
    await audit(req, m, "client.address_add", clientId, id);
    return reply.status(201).send({ id, ...(await view(m, clientId)) });
  });

  const addressId = (v: string) => {
    const id = z.uuid().safeParse(v);
    if (!id.success) throw new HttpError(404, "not_found");
    return id.data;
  };

  app.put<A>("/api/businesses/:id/clients/:clientId/addresses/:addressId", async (req) => {
    const { clientId } = req.params;
    const m = await member(req, req.params.id, clientId, "phi:write");
    const id = addressId(req.params.addressId);
    const b = body.parse(req.body);
    await inTransaction(db, async (c) => {
      await c.query("SELECT 1 FROM clients WHERE id = $1 FOR UPDATE", [clientId]);
      await requireAddress(c, clientId, id).catch(() => {
        throw new HttpError(404, "not_found");
      });
      if (b.main) await c.query("UPDATE client_addresses SET is_main = false WHERE client_id = $1 AND is_main AND id <> $2", [clientId, id]);
      await c.query(
        `UPDATE client_addresses SET label_enc = $2, address_enc = $3, access_notes_enc = CASE WHEN $4 THEN $5 ELSE access_notes_enc END, is_main = is_main OR $6, updated_at = now() WHERE id = $1`,
        [id, crypto.encrypt(b.label), crypto.encrypt(b.address.trim()), b.accessNotes !== undefined, b.accessNotes ? crypto.encrypt(b.accessNotes) : null, b.main === true],
      );
    });
    await audit(req, m, "client.address_update", clientId, id);
    return view(m, clientId);
  });

  /** Off the client's list. Visits already booked there keep it. */
  app.delete<A>("/api/businesses/:id/clients/:clientId/addresses/:addressId", async (req) => {
    const { clientId } = req.params;
    const m = await member(req, req.params.id, clientId, "phi:write");
    const id = addressId(req.params.addressId);
    await inTransaction(db, async (c) => {
      await c.query("SELECT 1 FROM clients WHERE id = $1 FOR UPDATE", [clientId]);
      const r = await c.query("UPDATE client_addresses SET archived_at = now(), is_main = false WHERE id = $1 AND client_id = $2 AND archived_at IS NULL", [id, clientId]);
      if (!r.rowCount) throw new HttpError(404, "not_found");
      // Another one becomes the main one.
      await c.query(
        `UPDATE client_addresses SET is_main = true WHERE id = (SELECT id FROM client_addresses WHERE client_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1)
          AND NOT EXISTS (SELECT 1 FROM client_addresses WHERE client_id = $1 AND is_main)`,
        [clientId],
      );
    });
    await audit(req, m, "client.address_remove", clientId, id);
    return view(m, clientId);
  });

  /** Where a visit is (every visit, for a series), or nowhere. */
  app.put<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/address", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    if (!(await addressesOn(db, m.businessId))) throw new HttpError(404, "not_found");
    const appt = addressId(req.params.appointmentId);
    const b = z.object({ addressId: z.uuid().nullable() }).parse(req.body);
    const row = (await db.query<{ client_id: string }>("SELECT client_id FROM appointments WHERE id = $1 AND business_id = $2 AND cancelled_at IS NULL", [appt, m.businessId])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    await requireClient(db, m, row.client_id);
    if (b.addressId) await requireAddress(db, row.client_id, b.addressId);
    await db.query("UPDATE appointments SET address_id = $2 WHERE id = $1", [appt, b.addressId]);
    await recordAudit(db, { action: "appointment.address", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: appt, ip: req.ip, metadata: { addressId: b.addressId ?? "none" } });
    return { ok: true };
  });
}
