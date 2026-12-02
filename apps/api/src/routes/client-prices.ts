import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { Db } from "../db.js";

/**
 * A client's own prices for services and packages. Anyone who checks clients out
 * (or sees them) can read them, so checkout and invoices fill them in; setting them
 * is for the owner, admins and managers (client details and the books).
 */
export async function registerClientPrices(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
  async function list(businessId: string, clientId: string) {
    const rows = (
      await db.query(
        `SELECT 'service' AS kind, s.id, s.name, s.price_cents AS standard, cp.price_cents AS price, s.duration_minutes AS sort
           FROM services s LEFT JOIN client_prices cp ON cp.client_id = $2 AND cp.item_kind = 'service' AND cp.item_id = s.id
          WHERE s.business_id = $1 AND s.active
         UNION ALL
         SELECT 'package', t.id, t.name, t.price_cents, cp.price_cents, 100000 + t.sessions
           FROM package_types t LEFT JOIN client_prices cp ON cp.client_id = $2 AND cp.item_kind = 'package' AND cp.item_id = t.id
          WHERE t.business_id = $1 AND t.active
          ORDER BY 6, 3`,
        [businessId, clientId],
      )
    ).rows;
    return rows.map((r) => ({ kind: r.kind as "service" | "package", itemId: r.id as string, name: r.name as string, standardCents: r.standard as number, priceCents: (r.price as number | null) ?? null }));
  }

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/prices", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!can(m.role, "sales:write") && !can(m.role, "phi:read")) throw new HttpError(403, "forbidden");
    await requireClient(db, m, req.params.clientId);
    const items = await list(m.businessId, req.params.clientId);
    await recordAudit(db, { action: "client.prices_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return { items, canChange: can(m.role, "phi:write") && can(m.role, "finance:read") };
  });

  /** Sets the client's prices (the whole list; leave an item out to use the usual price). */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/prices", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!can(m.role, "phi:write") || !can(m.role, "finance:read")) throw new HttpError(403, "forbidden", "Only the owner, admins and managers can set a client's prices.");
    await requireClient(db, m, req.params.clientId);
    const b = z
      .object({
        prices: z
          .array(z.object({ kind: z.enum(["service", "package"]), itemId: z.uuid(), priceCents: z.number().int().min(0, "Prices can't be below $0.00.").max(10_000_000) }))
          .max(500),
      })
      .parse(req.body);
    const known = new Set((await list(m.businessId, req.params.clientId)).map((i) => `${i.kind}:${i.itemId}`));
    for (const p of b.prices) if (!known.has(`${p.kind}:${p.itemId}`)) throw new HttpError(400, "invalid_input", "One of the services or packages was not found.");
    const q = await db.connect();
    try {
      await q.query("BEGIN");
      await q.query("DELETE FROM client_prices WHERE client_id = $1 AND business_id = $2", [req.params.clientId, m.businessId]);
      for (const p of b.prices) {
        await q.query("INSERT INTO client_prices (business_id, client_id, item_kind, item_id, price_cents, updated_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", [
          m.businessId, req.params.clientId, p.kind, p.itemId, p.priceCents, m.userId,
        ]);
      }
      await q.query("COMMIT");
    } catch (err) {
      await q.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      q.release();
    }
    await recordAudit(db, { action: "client.prices_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { count: b.prices.length } });
    return { ok: true };
  });
}
