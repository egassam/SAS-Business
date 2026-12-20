import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { can } from "@sas/core";
import { recordAudit } from "../audit.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { HttpError, requireMembership } from "../auth.js";
import { canSeeClient } from "../client-access.js";

/**
 * Sales in progress (owner, 2026-12-20): Checkout and Quick sale save as they're filled in, on the
 * server and encrypted, so a refresh, a dropped signal or another device can pick the sale up.
 * Anyone who can take sales sees them all; untouched for 7 days, they're thrown away.
 */
export const SALE_DRAFT_KEEP_DAYS = 7;
/** What a screen saves is its own; the server keeps it as given, within this size. */
const MAX_DATA = 200_000;

const body = z.object({
  screen: z.enum(["checkout", "quick_sale"]),
  clientId: z.uuid().nullable(),
  totalCents: z.number().int().min(0).max(100_000_000),
  data: z.record(z.string(), z.unknown()),
});

/** Throws away sales in progress untouched for 7 days (the background job, and before each list). */
export async function deleteOldSaleDrafts(db: Pick<Db, "query">, businessId?: string): Promise<number> {
  const r = await db.query(
    `DELETE FROM sale_drafts WHERE updated_at < now() - make_interval(days => $1)${businessId ? " AND business_id = $2" : ""}`,
    businessId ? [SALE_DRAFT_KEEP_DAYS, businessId] : [SALE_DRAFT_KEEP_DAYS],
  );
  return r.rowCount ?? 0;
}

export async function registerSaleDrafts(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function seller(req: FastifyRequest, businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "sales:write")) throw new HttpError(403, "forbidden");
    return m;
  }
  const idOk = (id: string) => z.uuid().safeParse(id).success;

  async function checked(m: { businessId: string; userId: string }, b: z.infer<typeof body>) {
    if (b.clientId && !(await canSeeClient(db, m.businessId, m.userId, b.clientId))) throw new HttpError(400, "invalid_input", "Choose a client from this business.");
    const data = JSON.stringify(b.data);
    if (data.length > MAX_DATA) throw new HttpError(400, "invalid_input", "This sale is too big to save.");
    return crypto.encrypt(data);
  }

  /** The list: who it's for, the total, who started it and when it was last changed. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/sale-drafts", async (req) => {
    const m = await seller(req, req.params.id);
    await deleteOldSaleDrafts(db, m.businessId);
    const rows = (
      await db.query(
        `SELECT d.id, d.screen, d.client_id, d.total_cents, d.updated_at, c.name_enc AS client_name_enc, u.name_enc AS started_by_enc
           FROM sale_drafts d LEFT JOIN clients c ON c.id = d.client_id JOIN users u ON u.id = d.created_by
          WHERE d.business_id = $1 AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.draft_id = d.id) ORDER BY d.updated_at DESC LIMIT 50`,
        [m.businessId],
      )
    ).rows;
    // A provider who can't see a client doesn't see their sale in progress either.
    const visible = [];
    for (const r of rows) if (!r.client_id || (await canSeeClient(db, m.businessId, m.userId, r.client_id))) visible.push(r);
    if (visible.length) {
      await recordAudit(db, { action: "sale_draft.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale_draft", ip: req.ip, metadata: { count: visible.length } });
    }
    return {
      drafts: visible.map((r) => ({
        id: r.id,
        screen: r.screen,
        clientName: r.client_name_enc ? crypto.decrypt(r.client_name_enc) : null,
        totalCents: r.total_cents,
        startedBy: crypto.decrypt(r.started_by_enc),
        updatedAt: r.updated_at,
      })),
    };
  });

  async function load(m: { businessId: string; userId: string }, draftId: string) {
    if (!idOk(draftId)) throw new HttpError(404, "not_found");
    // One already finished as a sale counts as gone (a save that arrived late can't bring it back).
    const d = (await db.query("SELECT * FROM sale_drafts d WHERE id = $1 AND business_id = $2 AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.draft_id = d.id)", [draftId, m.businessId])).rows[0];
    if (!d) throw new HttpError(404, "not_found", "This sale in progress is gone: it was finished, thrown away, or left for more than 7 days.");
    if (d.client_id && !(await canSeeClient(db, m.businessId, m.userId, d.client_id))) throw new HttpError(404, "not_found");
    return d;
  }

  app.get<{ Params: { id: string; draftId: string } }>("/api/businesses/:id/sale-drafts/:draftId", async (req) => {
    const m = await seller(req, req.params.id);
    const d = await load(m, req.params.draftId);
    await recordAudit(db, { action: "sale_draft.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale_draft", resourceId: d.id, ip: req.ip });
    return { id: d.id, screen: d.screen, clientId: d.client_id, totalCents: d.total_cents, updatedAt: d.updated_at, data: JSON.parse(crypto.decrypt(d.data_enc)) };
  });

  /**
   * Starts a sale in progress. The screen picks the id, so trying again after a lost reply never
   * makes a second one; one already finished as a sale can't come back.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/sale-drafts", async (req, reply) => {
    const m = await seller(req, req.params.id);
    const b = body.extend({ id: z.uuid().optional() }).parse(req.body);
    const enc = await checked(m, b);
    if (b.id && (await db.query("SELECT 1 FROM sales WHERE draft_id = $1", [b.id])).rowCount) {
      throw new HttpError(409, "already_finished", "This sale was already finished.");
    }
    const row = (
      await db.query<{ id: string }>(
        `INSERT INTO sale_drafts (id, business_id, screen, client_id, total_cents, data_enc, created_by, updated_by) VALUES (COALESCE($7::uuid, gen_random_uuid()),$1,$2,$3,$4,$5,$6,$6)
         ON CONFLICT (id) DO UPDATE SET screen = EXCLUDED.screen, client_id = EXCLUDED.client_id, total_cents = EXCLUDED.total_cents, data_enc = EXCLUDED.data_enc,
           updated_by = EXCLUDED.updated_by, updated_at = now()
           WHERE sale_drafts.business_id = EXCLUDED.business_id
         RETURNING id`,
        [m.businessId, b.screen, b.clientId, b.totalCents, enc, m.userId, b.id ?? null],
      )
    ).rows[0];
    if (!row) throw new HttpError(409, "conflict", "Start the sale again.");
    await recordAudit(db, { action: "sale_draft.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale_draft", resourceId: row.id, ip: req.ip });
    return reply.status(201).send({ id: row.id });
  });

  app.put<{ Params: { id: string; draftId: string } }>("/api/businesses/:id/sale-drafts/:draftId", async (req) => {
    const m = await seller(req, req.params.id);
    const d = await load(m, req.params.draftId);
    const b = body.parse(req.body);
    const enc = await checked(m, b);
    await db.query("UPDATE sale_drafts SET screen = $2, client_id = $3, total_cents = $4, data_enc = $5, updated_by = $6, updated_at = now() WHERE id = $1", [d.id, b.screen, b.clientId, b.totalCents, enc, m.userId]);
    await recordAudit(db, { action: "sale_draft.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale_draft", resourceId: d.id, ip: req.ip });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; draftId: string } }>("/api/businesses/:id/sale-drafts/:draftId", async (req) => {
    const m = await seller(req, req.params.id);
    const d = await load(m, req.params.draftId);
    await db.query("DELETE FROM sale_drafts WHERE id = $1", [d.id]);
    await recordAudit(db, { action: "sale_draft.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale_draft", resourceId: d.id, ip: req.ip });
    return { ok: true };
  });
}
