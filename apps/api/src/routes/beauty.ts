import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_BEAUTY_CONSENT_TEXT, PATCH_TEST_MONTHS, patchTestDateProblem, patchTestStatus, patchTestUntil, utcToZoned, type PatchTest } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { beautyOn, patchTestOf } from "../beauty.js";
import { requireClient, seesFullClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

/** The beauty form's wording, how long a patch test counts, and each client's last one (owner, 2026-12-24). */
export async function registerBeauty(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  type P = { Params: { id: string } };
  type C = { Params: { id: string; clientId: string } };

  app.get<P>("/api/businesses/:id/beauty/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (await db.query("SELECT intake_beauty_consent_text AS text, patch_test_months AS months FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const services = (await db.query("SELECT id, name, beauty, patch_test FROM services WHERE business_id = $1 AND active ORDER BY lower(name)", [m.businessId])).rows;
    return {
      consentText: b.text ?? DEFAULT_BEAUTY_CONSENT_TEXT, defaultConsentText: DEFAULT_BEAUTY_CONSENT_TEXT, patchTestMonths: b.months,
      services: services.filter((s) => s.beauty).map((s) => ({ id: s.id, name: s.name, patchTest: s.patch_test })),
    };
  });

  app.put<P>("/api/businesses/:id/beauty/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const months = `Enter ${PATCH_TEST_MONTHS.min} to ${PATCH_TEST_MONTHS.max} months.`;
    const b = z
      .object({
        consentText: z.string().trim().min(20, "Write the consent wording (at least a sentence).").max(10_000),
        patchTestMonths: z.number(months).int(months).min(PATCH_TEST_MONTHS.min, months).max(PATCH_TEST_MONTHS.max, months),
      })
      .parse(req.body);
    const own = b.consentText === DEFAULT_BEAUTY_CONSENT_TEXT ? null : b.consentText;
    await db.query("UPDATE businesses SET intake_beauty_consent_text = $2, patch_test_months = $3 WHERE id = $1", [m.businessId, own, b.patchTestMonths]);
    await recordAudit(db, { action: "beauty.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { customConsent: own !== null, patchTestMonths: b.patchTestMonths } });
    return { ok: true };
  });

  /** The front desk sees that a patch test is needed, never that someone reacted: that's for their providers. */
  async function view(businessId: string, clientId: string, full: boolean) {
    const b = (await db.query<{ timezone: string; months: number; test_enc: string | null }>("SELECT b.timezone, b.patch_test_months AS months, c.patch_test_enc AS test_enc FROM clients c JOIN businesses b ON b.id = c.business_id WHERE c.id = $1 AND b.id = $2", [clientId, businessId])).rows[0]!;
    const test = patchTestOf(crypto, b.test_enc);
    const today = utcToZoned(Date.now(), b.timezone).date;
    const status = patchTestStatus(test, b.months, today);
    if (!full) return { months: b.months, today, status: status === "reacted" ? "old" : status, test: null };
    return { months: b.months, today, status, test: test && { ...test, until: patchTestUntil(test.date, b.months) } };
  }

  app.get<C>("/api/businesses/:id/clients/:clientId/patch-test", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    await requireClient(db, m, req.params.clientId);
    if (!(await beautyOn(db, m.businessId))) throw new HttpError(404, "not_found");
    const out = await view(m.businessId, req.params.clientId, await seesFullClient(db, m.businessId, m.userId, req.params.clientId));
    await recordAudit(db, { action: "client.patch_test_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return out;
  });

  app.put<C>("/api/businesses/:id/clients/:clientId/patch-test", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const { clientId } = req.params;
    await requireClient(db, m, clientId);
    if (!(await beautyOn(db, m.businessId))) throw new HttpError(404, "not_found");
    // It says whether they reacted, so it's written down by someone who sees the whole record.
    if (!(await seesFullClient(db, m.businessId, m.userId, clientId))) throw new HttpError(403, "forbidden");
    const b = z.object({ date: z.string().max(10).nullable(), reacted: z.boolean().default(false) }).parse(req.body);
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    const problem = b.date === null ? null : patchTestDateProblem(b.date, utcToZoned(Date.now(), tz).date);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const test: PatchTest | null = b.date === null ? null : { date: b.date, reacted: b.reacted, from: "staff" };
    await db.query("UPDATE clients SET patch_test_enc = $2 WHERE id = $1", [clientId, test && crypto.encrypt(JSON.stringify(test))]);
    await recordAudit(db, { action: test ? "client.patch_test_save" : "client.patch_test_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip });
    return view(m.businessId, clientId, true);
  });
}
