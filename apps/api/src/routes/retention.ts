import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  RETENTION, can, fromDay, rewardProblem, needsFollowUp, parseBirthday, retentionNumbers, retentionStatus, suggestedNextVisit, toDay, utcToZoned,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { canSeeClient, requireClient, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { loadHistories } from "../retention-data.js";

interface Row { id: string; name_enc: string; phone_enc: string | null; email_enc: string | null; retention_snooze_until: string | null; retention_off: boolean }

/**
 * Customer retention: who is due for a visit and hasn't booked, the next visit to
 * suggest at checkout, and a few numbers. For anyone who books (schedule:write), and
 * only for clients they may see. Audited with ids and counts only.
 */
export async function registerRetention(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function member(req: Parameters<typeof requireMembership>[1], businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "schedule:write")) throw new HttpError(403, "forbidden");
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    return { ...m, tz, today: utcToZoned(Date.now(), tz).date };
  }

  const clientRows = (businessId: string, userId: string, one?: string) =>
    db.query<Row>(
      `SELECT c.id, c.name_enc, c.phone_enc, c.email_enc, c.retention_snooze_until, c.retention_off FROM clients c
        WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)} ${one ? "AND c.id = $3" : ""}`,
      one ? [businessId, userId, one] : [businessId, userId],
    );

  app.get<{ Params: { id: string } }>("/api/businesses/:id/retention", async (req) => {
    const m = await member(req, req.params.id);
    const clients = (await clientRows(m.businessId, m.userId)).rows;
    const all = await loadHistories(db, m.businessId, m.tz, m.today, clients);
    const list: Array<Record<string, unknown>> = [];
    const notSuggested: Array<{ clientId: string; name: string }> = [];
    for (const c of clients) {
      const s = retentionStatus(all.get(c.id)!, m.today);
      if (needsFollowUp(s)) {
        list.push({
          clientId: c.id,
          name: crypto.decrypt(c.name_enc),
          phone: c.phone_enc ? crypto.decrypt(c.phone_enc) : null,
          email: c.email_enc ? crypto.decrypt(c.email_enc) : null,
          ...s,
        });
      } else if (s.state === "off") notSuggested.push({ clientId: c.id, name: crypto.decrypt(c.name_enc) });
    }
    list.sort((a, b) => (b.daysLate as number) - (a.daysLate as number));
    notSuggested.sort((a, b) => a.name.localeCompare(b.name));
    await recordAudit(db, {
      action: "retention.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip,
      metadata: { count: list.length },
    });
    return { today: m.today, clients: list, notSuggested, numbers: retentionNumbers([...all.values()], m.today) };
  });

  /** Counts only, for the home screen: how many to reach out to. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/retention/summary", async (req) => {
    const m = await member(req, req.params.id);
    const clients = (await clientRows(m.businessId, m.userId)).rows;
    const n = retentionNumbers([...(await loadHistories(db, m.businessId, m.tz, m.today, clients)).values()], m.today);
    await recordAudit(db, { action: "retention.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip, metadata: { count: n.due + n.late } });
    return { due: n.due, late: n.late };
  });

  /** One client: where they stand, and the next visit to suggest (used after checkout). */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/retention/:clientId", async (req) => {
    const m = await member(req, req.params.id);
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    const c = (await clientRows(m.businessId, m.userId, req.params.clientId)).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    const h = (await loadHistories(db, m.businessId, m.tz, m.today, [c])).get(c.id)!;
    await recordAudit(db, { action: "retention.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: c.id, ip: req.ip });
    return {
      ...retentionStatus(h, m.today),
      suggestedDate: suggestedNextVisit(h, m.today),
      serviceId: h.latest?.serviceId ?? null,
      staffUserId: h.latest?.staffUserId ?? null,
    };
  });

  /** "Skip for now" (30 days), "Don't suggest", or "Suggest again". */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/retention/:clientId", async (req) => {
    const m = await member(req, req.params.id);
    const { action } = z.object({ action: z.enum(["skip", "off", "on"]) }).parse(req.body);
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    const until = action === "skip" ? fromDay(toDay(m.today) + RETENTION.snoozeDays) : null;
    const r = await db.query(
      `UPDATE clients c SET retention_snooze_until = $4, retention_off = $5
        WHERE c.business_id = $1 AND c.id = $3 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`,
      [m.businessId, m.userId, req.params.clientId, until, action === "off"],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, {
      action: "client.retention_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip,
      metadata: { action },
    });
    return { ok: true, snoozeUntil: until };
  });

  /** Clears the date of birth a client gave in the portal (a mistake), so they're asked again. */
  app.delete<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/birth-date", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    await requireClient(db, m, req.params.clientId);
    await db.query("UPDATE clients SET birth_date_enc = NULL WHERE id = $2 AND business_id = $1", [m.businessId, req.params.clientId]);
    await recordAudit(db, {
      action: "client.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip,
      metadata: { fields: "birth_date", cleared: true },
    });
    return { ok: true };
  });

  /** A client's birthday (month and day) and who referred them. */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/details", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    await requireClient(db, m, req.params.clientId);
    const b = z.object({ birthday: z.string().max(20).default(""), referredById: z.uuid().nullable().default(null) }).parse(req.body);
    const birthday = b.birthday.trim() ? parseBirthday(b.birthday) : null;
    if (b.birthday.trim() && !birthday) throw new HttpError(400, "invalid_input", "Enter the birthday as month and day, like 3/14.");
    if (b.referredById) {
      if (b.referredById === req.params.clientId) throw new HttpError(400, "invalid_input", "A client can't refer themselves.");
      const ok = (await db.query("SELECT 1 FROM clients WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [b.referredById, m.businessId])).rowCount;
      if (!ok || !(await canSeeClient(db, m.businessId, m.userId, b.referredById))) throw new HttpError(400, "invalid_input", "Choose who referred them from your clients.");
    }
    await db.query("UPDATE clients SET birthday_enc = $3, referred_by = $4 WHERE id = $2 AND business_id = $1", [m.businessId, req.params.clientId, birthday ? crypto.encrypt(birthday) : null, b.referredById]);
    await recordAudit(db, {
      action: "client.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip,
      metadata: { fields: "birthday,referred_by" },
    });
    return { birthday: birthday ?? "", referredById: b.referredById };
  });

  /** Loyalty and referral rewards (paid as account credit). For the owner, admins and managers. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/reward-settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "marketing:write");
    const r = (await db.query("SELECT loyalty_visits, loyalty_credit_cents, referral_credit_cents FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const given = (
      await db.query<{ kind: string; n: number; cents: number }>(
        `SELECT r.kind, COUNT(*)::int AS n, COALESCE(SUM(e.amount_cents), 0)::int AS cents FROM client_rewards r JOIN client_credit_entries e ON e.id = r.credit_entry_id
          WHERE r.business_id = $1 GROUP BY r.kind`,
        [m.businessId],
      )
    ).rows;
    const of = (k: string) => ({ count: given.find((g) => g.kind === k)?.n ?? 0, cents: given.find((g) => g.kind === k)?.cents ?? 0 });
    return { loyaltyVisits: r.loyalty_visits, loyaltyCreditCents: r.loyalty_credit_cents, referralCreditCents: r.referral_credit_cents, given: { loyalty: of("loyalty"), referral: of("referral") } };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/reward-settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "marketing:write");
    const n = z.number().int().nullable();
    const b = z.object({ loyaltyVisits: n, loyaltyCreditCents: n, referralCreditCents: n }).parse(req.body);
    const problem = rewardProblem(b);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    await db.query("UPDATE businesses SET loyalty_visits = $2, loyalty_credit_cents = $3, referral_credit_cents = $4 WHERE id = $1", [
      m.businessId, b.loyaltyVisits, b.loyaltyCreditCents, b.referralCreditCents,
    ]);
    await recordAudit(db, { action: "rewards.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { loyaltyVisits: b.loyaltyVisits, loyaltyCreditCents: b.loyaltyCreditCents, referralCreditCents: b.referralCreditCents } });
    return { ok: true };
  });
}
