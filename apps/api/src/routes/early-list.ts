import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { isPlatformHome } from "../platform-billing.js";

export interface EarlyListSignup {
  name: string;
  email: string;
  businessType: string;
  joinedAt: string;
}

const signups = z.object({
  signups: z.array(z.object({ name: z.string().max(200), email: z.string().max(300), businessType: z.string().max(100), joinedAt: z.string().max(40) })).max(100_000),
});

/**
 * The Early list page: people who joined the list on the No SAS Business website. Only
 * on an install with EARLY_LIST_URL set, and only for the owner of No SAS Business's own
 * business (or, until that's made, the never-billed one). The app
 * makes a secret key (shown once, kept encrypted); the owner saves it on the website as
 * the EARLY_LIST_KEY secret, and the app sends it to read the list. Views are audited
 * with a count only; names and emails are never logged.
 */
export async function registerEarlyList(app: FastifyInstance, { db, crypto, url }: { db: Db; crypto: FieldCrypto; url: string | undefined }): Promise<void> {
  const owner = async (req: Parameters<typeof requireMembership>[1], id: string) => {
    if (!url) throw new HttpError(404, "not_found");
    const m = await requireMembership(db, req, id, "business:manage");
    // Only No SAS Business's own business has the website's list (owner, 2026-12-18).
    const own = await isPlatformHome(db, m.businessId, m.userId);
    if (!own) throw new HttpError(404, "not_found");
    return m;
  };
  const keyOf = async (businessId: string) => {
    const enc = (await db.query<{ k: string | null }>("SELECT early_list_key_enc AS k FROM businesses WHERE id = $1", [businessId])).rows[0]?.k;
    return enc ? crypto.decrypt(enc) : null;
  };
  const site = url ? new URL(url) : null;

  app.get<{ Params: { id: string } }>("/api/businesses/:id/early-list", async (req) => {
    const m = await owner(req, req.params.id);
    const key = await keyOf(m.businessId);
    if (!key) return { connected: false, site: site!.host, signups: [] as EarlyListSignup[] };
    let res: Response;
    try {
      res = await fetch(new URL("/api/early-list/export", site!), { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new HttpError(502, "site_unreachable", `Couldn't reach ${site!.host}. Check your internet connection and try again.`);
    }
    if (res.status === 401 || res.status === 404) {
      await recordAudit(db, { action: "early_list.view", outcome: "denied", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
      throw new HttpError(409, "key_mismatch", `The website didn't accept the key. Check the EARLY_LIST_KEY secret on the website matches the key you made here, and that the website has been deployed since.`);
    }
    if (!res.ok) throw new HttpError(502, "site_error", `${site!.host} had a problem (${res.status}). Try again in a minute.`);
    const parsed = signups.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new HttpError(502, "site_error", `${site!.host} sent something unexpected. Try again in a minute.`);
    await recordAudit(db, { action: "early_list.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { count: parsed.data.signups.length } });
    return { connected: true, site: site!.host, signups: parsed.data.signups };
  });

  /** Makes a new secret key (replacing any old one) and shows it this once. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/early-list/key", async (req) => {
    const m = await owner(req, req.params.id);
    z.object({}).passthrough().parse(req.body ?? {});
    const key = randomBytes(32).toString("base64url");
    await db.query("UPDATE businesses SET early_list_key_enc = $2 WHERE id = $1", [m.businessId, crypto.encrypt(key)]);
    await recordAudit(db, { action: "early_list.key_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { key };
  });

  app.delete<{ Params: { id: string } }>("/api/businesses/:id/early-list/key", async (req) => {
    const m = await owner(req, req.params.id);
    await db.query("UPDATE businesses SET early_list_key_enc = NULL WHERE id = $1", [m.businessId]);
    await recordAudit(db, { action: "early_list.key_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { ok: true };
  });
}
