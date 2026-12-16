import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { isClientsProvider, requireClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

/**
 * Sharing a client's information with other providers, only with the client's OK:
 * recorded here by one of the client's own providers (for chosen providers, or
 * everyone in the business), or given by the client on their consent form.
 */
export async function registerSharing(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const clientParam = (v: string) => {
    const r = z.uuid().safeParse(v);
    if (!r.success) throw new HttpError(404, "not_found");
    return r.data;
  };

  async function sharing(businessId: string, clientId: string, viewerId: string) {
    const c = (await db.query("SELECT share_all, share_all_source, share_all_at FROM clients WHERE id = $1", [clientId])).rows[0];
    const people = (
      await db.query(
        `SELECT u.id, u.name_enc, m.specialty, a.kind, a.source FROM memberships m JOIN users u ON u.id = m.user_id
           LEFT JOIN client_access a ON a.client_id = $2 AND a.user_id = m.user_id AND a.revoked_at IS NULL
          WHERE m.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk') ORDER BY m.created_at`,
        [businessId, clientId],
      )
    ).rows;
    return {
      shareAll: c.share_all,
      shareAllSource: c.share_all_source,
      shareAllAt: c.share_all_at ? new Date(c.share_all_at).toISOString() : null,
      people: people.map((p) => ({ userId: p.id, name: crypto.decrypt(p.name_enc), specialty: p.specialty, access: p.kind as "provider" | "shared" | null, isYou: p.id === viewerId })),
      canChange: await isClientsProvider(db, clientId, viewerId),
    };
  }

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/sharing", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = clientParam(req.params.clientId);
    await requireClient(db, m, clientId);
    await recordAudit(db, { action: "sharing.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip });
    return sharing(m.businessId, clientId, m.userId);
  });

  /**
   * Records who may see this client: everyone, or chosen providers. Only one of the
   * client's own providers can change it, and adding anyone needs the client's OK.
   */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/sharing", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = clientParam(req.params.clientId);
    await requireClient(db, m, clientId);
    if (!(await isClientsProvider(db, clientId, m.userId))) throw new HttpError(403, "forbidden", "Only the client's own provider can change who sees their information.");
    const b = z.object({ shareAll: z.boolean(), sharedWith: z.array(z.uuid()).max(200), clientAgreed: z.boolean() }).parse(req.body);
    const before = await sharing(m.businessId, clientId, m.userId);
    const nowShared = new Set(before.people.filter((p) => p.access === "shared").map((p) => p.userId));
    const adding = (b.shareAll && !before.shareAll) || b.sharedWith.some((id) => !nowShared.has(id));
    if (adding && !b.clientAgreed) throw new HttpError(400, "consent_needed", "Confirm the client agreed before sharing their information.");
    const members = new Set(before.people.map((p) => p.userId));
    if (b.sharedWith.some((id) => !members.has(id))) throw new HttpError(400, "invalid_input", "Choose people on your team.");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      if (b.shareAll !== before.shareAll) {
        await client.query("UPDATE clients SET share_all = $2, share_all_source = 'recorded', share_all_at = now(), share_all_by = $3 WHERE id = $1", [clientId, b.shareAll, m.userId]);
      }
      for (const id of b.sharedWith) {
        await client.query(
          `INSERT INTO client_access (client_id, user_id, business_id, kind, source, granted_by) VALUES ($1,$2,$3,'shared','recorded',$4)
           ON CONFLICT (client_id, user_id) DO UPDATE SET revoked_at = NULL, revoked_by = NULL
             WHERE client_access.kind = 'shared'`,
          [clientId, id, m.businessId, m.userId],
        );
      }
      // Stop sharing with anyone no longer chosen (the client's own providers stay).
      await client.query("UPDATE client_access SET revoked_at = now(), revoked_by = $3 WHERE client_id = $1 AND kind = 'shared' AND revoked_at IS NULL AND NOT (user_id = ANY($2))", [
        clientId, b.sharedWith, m.userId,
      ]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, {
      action: "client.sharing_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip,
      metadata: { shareAll: b.shareAll, sharedWith: b.sharedWith.length, clientAgreed: b.clientAgreed },
    });
    return sharing(m.businessId, clientId, m.userId);
  });
}
