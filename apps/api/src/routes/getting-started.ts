import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SETUP_STEP_IDS, setupStepsFor, type SetupStepId } from "@sas/core";
import { recordAudit } from "../audit.js";
import { requireMembership } from "../auth.js";
import type { Db } from "../db.js";

interface Row {
  modules: string[];
  setup_skipped: string[];
  setup_hidden: boolean;
  services: boolean;
  hours: boolean;
  email: boolean;
  booking: boolean;
  cards: boolean;
  clients: boolean;
  team: boolean;
}

/** Getting started: which first steps are done, worked out from what the business really has. Owner only; no client details, only whether there are any. */
export function registerGettingStarted(app: FastifyInstance, { db }: { db: Db }): void {
  async function state(businessId: string) {
    const b = (
      await db.query<Row>(
        // The built-in services start without a price, so one with a price means the owner set them up.
        `SELECT modules, setup_skipped, setup_hidden,
                EXISTS (SELECT 1 FROM services WHERE business_id = b.id AND active AND price_cents > 0) AS services,
                EXISTS (SELECT 1 FROM staff_hours WHERE business_id = b.id) AS hours,
                smtp_host IS NOT NULL AS email,
                booking_enabled AS booking,
                (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL) AS cards,
                EXISTS (SELECT 1 FROM clients WHERE business_id = b.id) AS clients,
                ((SELECT count(*) FROM memberships WHERE business_id = b.id) > 1
                  OR EXISTS (SELECT 1 FROM team_invitations WHERE business_id = b.id AND cancelled_at IS NULL)) AS team
           FROM businesses b WHERE id = $1`,
        [businessId],
      )
    ).rows[0]!;
    return {
      hidden: b.setup_hidden,
      steps: setupStepsFor(b.modules).map((s) => ({ id: s.id, done: b[s.id as SetupStepId], skipped: b.setup_skipped.includes(s.id) })),
    };
  }

  app.get<{ Params: { id: string } }>("/api/businesses/:id/getting-started", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    return state(m.businessId);
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/getting-started", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z.object({ hidden: z.boolean().optional(), skip: z.object({ id: z.enum(SETUP_STEP_IDS), on: z.boolean() }).optional() }).parse(req.body);
    if (b.hidden !== undefined) await db.query("UPDATE businesses SET setup_hidden = $2 WHERE id = $1", [m.businessId, b.hidden]);
    if (b.skip)
      await db.query(`UPDATE businesses SET setup_skipped = array_remove(setup_skipped, $2::text) ${b.skip.on ? "|| ARRAY[$2::text]" : ""} WHERE id = $1`, [m.businessId, b.skip.id]);
    await recordAudit(db, {
      action: "business.setup_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip,
      metadata: { ...(b.hidden !== undefined ? { hidden: b.hidden } : {}), ...(b.skip ? { step: b.skip.id, skipped: b.skip.on } : {}) },
    });
    return state(m.businessId);
  });
}
