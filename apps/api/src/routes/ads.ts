import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AD_CODE_PATTERN,
  AD_GOAL_IDS,
  AD_LIMITS,
  AD_PLACE_IDS,
  AD_STATUS_IDS,
  EMPTY_AD_COPY,
  adCodeBase,
  adCopyProblem,
  adNumbers,
  adWarnings,
  can,
  type AdCopy,
  type AdTotals,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { syncExpense } from "../ledger.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { inTransaction } from "./scheduling.js";

const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const line = (max: number) => z.string().trim().max(max);

const adBody = z.object({
  name: z.string().trim().min(1, "Give the ad a name, like “Holiday gift cards”.").max(AD_LIMITS.name),
  goal: z.enum(AD_GOAL_IDS as [string, ...string[]], { message: "Choose what the ad is for." }),
  designId: z.uuid().nullable().default(null),
  landing: z.enum(["booking", "page"]).default("booking"),
  copy: z.object({
    primaryText: line(AD_LIMITS.primaryText.max).default(""),
    headline: line(AD_LIMITS.headline.max).default(""),
    description: line(AD_LIMITS.description.max).default(""),
    googleHeadlines: z.array(line(200)).max(30).default([]),
    googleDescriptions: z.array(line(400)).max(30).default([]),
  }),
  area: line(AD_LIMITS.area).default(""),
  radiusMiles: z.number().int().min(1).max(100).nullable().default(null),
  dailyBudgetCents: z.number().int().min(0).max(1_000_000).default(0),
  startDate: day.nullable().default(null),
  endDate: day.nullable().default(null),
  status: z.enum(AD_STATUS_IDS as [string, ...string[]]).default("draft"),
});

const spendBody = z.object({
  date: day,
  place: z.enum(AD_PLACE_IDS as [string, ...string[]]),
  spendCents: z.number().int().min(0).max(100_000_000),
  impressions: z.number().int().min(0).max(1_000_000_000).default(0),
  clicks: z.number().int().min(0).max(1_000_000_000).default(0),
  /** Also add the spend to Accounting as an advertising expense (needs finance:write). */
  addExpense: z.boolean().default(true),
});

interface AdRow {
  id: string;
  name: string;
  goal: string;
  code: string;
  design_id: string | null;
  landing: "booking" | "page";
  copy_enc: string;
  area: string;
  radius_miles: number | null;
  daily_budget_cents: number;
  start_date: string | null;
  end_date: string | null;
  status: string;
  updated_at: Date;
}

/**
 * Ads. Ads hold business marketing wording only and never client information; the
 * counts of bookings they bring in come from the ad's code in its link (no pixels,
 * no client lists sent anywhere). Needs marketing:write (owner, admin, manager).
 */
export async function registerAds(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const member = (req: FastifyRequest, businessId: string) => requireMembership(db, req, businessId, "marketing:write");
  const clean = (c: AdCopy): AdCopy => ({
    ...c,
    googleHeadlines: c.googleHeadlines.map((h) => h.trim()).filter(Boolean),
    googleDescriptions: c.googleDescriptions.map((d) => d.trim()).filter(Boolean),
  });
  const parse = (body: unknown) => {
    const b = adBody.parse(body);
    const copy = clean(b.copy);
    const problem = adCopyProblem(copy);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if (b.startDate && b.endDate && b.endDate < b.startDate) throw new HttpError(400, "invalid_input", "The end date is before the start date.");
    return { ...b, copy };
  };

  async function totals(businessId: string, adIds: string[]): Promise<Map<string, AdTotals>> {
    const out = new Map<string, AdTotals>(adIds.map((id) => [id, { spendCents: 0, impressions: 0, clicks: 0, bookings: 0, newClients: 0, salesCents: 0 }]));
    if (!adIds.length) return out;
    const spend = await db.query(
      "SELECT ad_id, SUM(spend_cents)::int AS spend, SUM(impressions)::int AS imp, SUM(clicks)::int AS clicks FROM ad_spend WHERE business_id = $1 AND ad_id = ANY($2) GROUP BY ad_id",
      [businessId, adIds],
    );
    for (const r of spend.rows) Object.assign(out.get(r.ad_id)!, { spendCents: r.spend, impressions: r.imp, clicks: r.clicks });
    // Bookings that weren't cancelled; what their checkouts came to (before tips, less refunds).
    const booked = await db.query(
      `SELECT b.ad_id, COUNT(*)::int AS bookings, COUNT(*) FILTER (WHERE b.new_client)::int AS new_clients,
              COALESCE(SUM((SELECT COALESCE(SUM(s.total_cents - s.tip_cents), 0) - COALESCE((SELECT SUM(r.amount_cents) FROM sale_refunds r JOIN sales s2 ON s2.id = r.sale_id WHERE s2.appointment_id = a.id), 0)
                            FROM sales s WHERE s.appointment_id = a.id)), 0)::int AS sales
         FROM ad_bookings b JOIN appointments a ON a.id = b.appointment_id
        WHERE a.business_id = $1 AND b.ad_id = ANY($2) AND a.cancelled_at IS NULL
        GROUP BY b.ad_id`,
      [businessId, adIds],
    );
    for (const r of booked.rows) Object.assign(out.get(r.ad_id)!, { bookings: r.bookings, newClients: r.new_clients, salesCents: Math.max(0, r.sales) });
    return out;
  }

  const view = (r: AdRow) => {
    const copy = { ...EMPTY_AD_COPY, ...(JSON.parse(crypto.decrypt(r.copy_enc)) as Partial<AdCopy>) };
    return {
      id: r.id,
      name: r.name,
      goal: r.goal,
      code: r.code,
      designId: r.design_id,
      landing: r.landing,
      copy,
      warnings: adWarnings(copy),
      area: r.area,
      radiusMiles: r.radius_miles,
      dailyBudgetCents: r.daily_budget_cents,
      startDate: r.start_date,
      endDate: r.end_date,
      status: r.status,
      updatedAt: r.updated_at,
    };
  };

  async function adOf(businessId: string, id: string): Promise<AdRow> {
    const r = (await db.query<AdRow>("SELECT * FROM ads WHERE id = $1 AND business_id = $2", [id, businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found", "That ad wasn't found.");
    return r;
  }

  async function checkDesign(businessId: string, designId: string | null) {
    if (!designId) return;
    const ok = (await db.query("SELECT 1 FROM marketing_designs WHERE id = $1 AND business_id = $2", [designId, businessId])).rowCount;
    if (!ok) throw new HttpError(400, "invalid_input", "Choose one of your designs.");
  }

  /** Where ad links lead: the booking page and the business page, when they are on. */
  async function landings(businessId: string) {
    const b = (await db.query("SELECT booking_enabled, booking_slug, page_enabled, page_slug FROM businesses WHERE id = $1", [businessId])).rows[0]!;
    return {
      bookingPath: b.booking_enabled && b.booking_slug ? `/book/${b.booking_slug}` : null,
      pagePath: b.page_enabled && b.page_slug ? `/p/${b.page_slug}` : null,
    };
  }

  app.get<{ Params: { id: string } }>("/api/businesses/:id/ads", async (req) => {
    const m = await member(req, req.params.id);
    const rows = (await db.query<AdRow>("SELECT * FROM ads WHERE business_id = $1 ORDER BY updated_at DESC", [m.businessId])).rows;
    const t = await totals(m.businessId, rows.map((r) => r.id));
    const ads = rows.map((r) => ({ id: r.id, name: r.name, goal: r.goal, code: r.code, status: r.status, startDate: r.start_date, endDate: r.end_date, numbers: adNumbers(t.get(r.id)!) }));
    const all = adNumbers(
      [...t.values()].reduce(
        (a, n) => ({ spendCents: a.spendCents + n.spendCents, impressions: a.impressions + n.impressions, clicks: a.clicks + n.clicks, bookings: a.bookings + n.bookings, newClients: a.newClients + n.newClients, salesCents: a.salesCents + n.salesCents }),
        { spendCents: 0, impressions: 0, clicks: 0, bookings: 0, newClients: 0, salesCents: 0 },
      ),
    );
    return { ads, totals: all, ...(await landings(m.businessId)) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/ads", async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = parse(req.body);
    await checkDesign(m.businessId, b.designId);
    // A readable code from the name, with a random ending so links can't be guessed from each other.
    let id: string | null = null;
    for (let i = 0; i < 5 && !id; i++) {
      const code = `${adCodeBase(b.name)}-${randomBytes(3).toString("hex").slice(0, 4)}`;
      if (!AD_CODE_PATTERN.test(code)) continue;
      try {
        id = (
          await db.query<{ id: string }>(
            `INSERT INTO ads (business_id, name, goal, code, design_id, landing, copy_enc, area, radius_miles, daily_budget_cents, start_date, end_date, status, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
            [m.businessId, b.name, b.goal, code, b.designId, b.landing, crypto.encrypt(JSON.stringify(b.copy)), b.area, b.radiusMiles, b.dailyBudgetCents, b.startDate, b.endDate, b.status, m.userId],
          )
        ).rows[0]!.id;
      } catch (err) {
        if ((err as { code?: string }).code !== "23505") throw err;
      }
    }
    if (!id) throw new HttpError(500, "internal", "Could not save the ad. Please try again.");
    await recordAudit(db, { action: "ad.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "ad", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  app.get<{ Params: { id: string; adId: string } }>("/api/businesses/:id/ads/:adId", async (req) => {
    const m = await member(req, req.params.id);
    const r = await adOf(m.businessId, uuidParam(req.params.adId));
    const spend = (
      await db.query("SELECT id, spend_date, place, spend_cents, impressions, clicks, expense_id FROM ad_spend WHERE ad_id = $1 ORDER BY spend_date DESC, created_at DESC", [r.id])
    ).rows.map((s) => ({ id: s.id, date: s.spend_date, place: s.place, spendCents: s.spend_cents, impressions: s.impressions, clicks: s.clicks, inExpenses: !!s.expense_id }));
    return { ...view(r), numbers: adNumbers((await totals(m.businessId, [r.id])).get(r.id)!), spend, ...(await landings(m.businessId)) };
  });

  app.put<{ Params: { id: string; adId: string } }>("/api/businesses/:id/ads/:adId", async (req) => {
    const m = await member(req, req.params.id);
    const r = await adOf(m.businessId, uuidParam(req.params.adId));
    const b = parse(req.body);
    await checkDesign(m.businessId, b.designId);
    await db.query(
      `UPDATE ads SET name = $2, goal = $3, design_id = $4, landing = $5, copy_enc = $6, area = $7, radius_miles = $8, daily_budget_cents = $9, start_date = $10, end_date = $11, status = $12, updated_at = now()
        WHERE id = $1`,
      [r.id, b.name, b.goal, b.designId, b.landing, crypto.encrypt(JSON.stringify(b.copy)), b.area, b.radiusMiles, b.dailyBudgetCents, b.startDate, b.endDate, b.status],
    );
    await recordAudit(db, { action: "ad.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "ad", resourceId: r.id, ip: req.ip, metadata: { status: b.status } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; adId: string } }>("/api/businesses/:id/ads/:adId", async (req) => {
    const m = await member(req, req.params.id);
    const r = await adOf(m.businessId, uuidParam(req.params.adId));
    const spent = (await db.query("SELECT 1 FROM ad_spend WHERE ad_id = $1 LIMIT 1", [r.id])).rowCount;
    if (spent) throw new HttpError(409, "ad_has_spend", "This ad has spending recorded, so it's kept for your records. Mark it Ended instead.");
    await db.query("DELETE FROM ads WHERE id = $1", [r.id]);
    await recordAudit(db, { action: "ad.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "ad", resourceId: r.id, ip: req.ip });
    return { ok: true };
  });

  app.post<{ Params: { id: string; adId: string } }>("/api/businesses/:id/ads/:adId/spend", async (req, reply) => {
    const m = await member(req, req.params.id);
    const r = await adOf(m.businessId, uuidParam(req.params.adId));
    const b = spendBody.parse(req.body);
    const expense = b.addExpense && b.spendCents > 0 && can(m.role, "finance:write");
    const id = await inTransaction(db, async (c) => {
      let expenseId: string | null = null;
      if (expense) {
        const place = { meta: "Facebook and Instagram", google: "Google", other: "" }[b.place as "meta" | "google" | "other"];
        expenseId = (
          await c.query<{ id: string }>(
            "INSERT INTO expenses (business_id, expense_date, category, amount_cents, method, vendor_enc, note_enc, created_by) VALUES ($1,$2,'advertising',$3,'card',$4,$5,$6) RETURNING id",
            [m.businessId, b.date, b.spendCents, place ? crypto.encrypt(place) : null, crypto.encrypt(`Ad: ${r.name}`), m.userId],
          )
        ).rows[0]!.id;
        await syncExpense(c, crypto, m.businessId, expenseId, m.userId);
      }
      return (
        await c.query<{ id: string }>(
          "INSERT INTO ad_spend (business_id, ad_id, spend_date, place, spend_cents, impressions, clicks, expense_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
          [m.businessId, r.id, b.date, b.place, b.spendCents, b.impressions, b.clicks, expenseId, m.userId],
        )
      ).rows[0]!.id;
    });
    await recordAudit(db, { action: "ad.spend", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "ad", resourceId: r.id, ip: req.ip, metadata: { spendCents: b.spendCents, expense } });
    return reply.status(201).send({ id, addedToExpenses: expense });
  });

  app.delete<{ Params: { id: string; adId: string; spendId: string } }>("/api/businesses/:id/ads/:adId/spend/:spendId", async (req) => {
    const m = await member(req, req.params.id);
    const r = await adOf(m.businessId, uuidParam(req.params.adId));
    const s = (await db.query("SELECT id, expense_id FROM ad_spend WHERE id = $1 AND ad_id = $2", [uuidParam(req.params.spendId), r.id])).rows[0];
    if (!s) throw new HttpError(404, "not_found");
    if (s.expense_id && !can(m.role, "finance:write")) throw new HttpError(403, "forbidden", "This spending is in Accounting; ask the owner or bookkeeper to remove it.");
    await inTransaction(db, async (c) => {
      // The matching expense is marked deleted (kept, so the books can be traced).
      if (s.expense_id) {
        await c.query("UPDATE expenses SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [s.expense_id]);
        await syncExpense(c, crypto, m.businessId, s.expense_id, m.userId);
      }
      await c.query("DELETE FROM ad_spend WHERE id = $1", [s.id]);
    });
    await recordAudit(db, { action: "ad.spend_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "ad", resourceId: r.id, ip: req.ip });
    return { ok: true };
  });
}

/** Called by online booking: count a booking for the ad whose code was in the link. Unknown codes are ignored. */
export async function recordAdBooking(db: Db, businessId: string, code: string | undefined, appointmentId: string, newClient: boolean): Promise<void> {
  if (!code || !AD_CODE_PATTERN.test(code)) return;
  const ad = (await db.query<{ id: string }>("SELECT id FROM ads WHERE business_id = $1 AND code = $2", [businessId, code])).rows[0];
  if (!ad) return;
  await db.query("INSERT INTO ad_bookings (ad_id, appointment_id, new_client) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [ad.id, appointmentId, newClient]);
}
