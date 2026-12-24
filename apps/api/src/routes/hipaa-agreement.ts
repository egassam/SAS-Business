import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hipaaAgreement, hipaaAgreementText } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import { codeMailSettings } from "../code-mail.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { sendMail } from "../email.js";
import { agreementNeed, agreementUs, type SignedAgreement } from "../hipaa-agreement.js";
import { isPlatformAdmin } from "../platform-billing.js";
import { PLATFORM_CONTACT } from "./data.js";

const line = (message: string, max = 120) => z.string().trim().min(2, message).max(max);

/** Signing the HIPAA agreement (each business's owner), and our side of it (the No SAS Business admin). See ../hipaa-agreement.ts. */
export function registerHipaaAgreement(app: FastifyInstance, { db, crypto, config }: { db: Db; crypto: FieldCrypto; config: Config }): void {
  const signedView = (r: { signed_enc: string; signed_at: Date }) => ({ ...(JSON.parse(crypto.decrypt(r.signed_enc)) as SignedAgreement), at: new Date(r.signed_at).toISOString() });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/hipaa-agreement", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    const last = (await db.query("SELECT signed_enc, signed_at FROM hipaa_agreements WHERE business_id = $1 ORDER BY signed_at DESC LIMIT 1", [m.businessId])).rows[0];
    const need = await agreementNeed(db, m.businessId);
    const us = await agreementUs(db, crypto);
    const name = (await db.query<{ n: string }>("SELECT name AS n FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.n;
    return {
      need,
      /** Only an owner can sign for the business. */
      canSign: m.role === "owner",
      business: name,
      us: need ? us : null,
      doc: need && us ? hipaaAgreement(us, name, PLATFORM_CONTACT) : null,
      signed: last ? signedView(last) : null,
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/hipaa-agreement/sign", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    if (m.role !== "owner") throw new HttpError(403, "forbidden", "Only an owner can sign for the business.");
    const b = z
      .object({
        customer: line("Enter the business's legal name."), name: line("Type your full name to sign."), title: line("Enter your title, like Owner.", 80),
        agreed: z.literal(true, { error: "Check the box to agree." }), version: z.string().max(40),
      })
      .parse(req.body);
    const us = await agreementUs(db, crypto);
    if (!us || !(await agreementNeed(db, m.businessId))) throw new HttpError(409, "nothing_to_sign", "There's nothing to sign right now. Open this page again.");
    const doc = hipaaAgreement(us, b.customer, PLATFORM_CONTACT);
    if (doc.version !== b.version) throw new HttpError(409, "changed", "The agreement was updated. Open this page again and read the new wording first.");
    const signed: SignedAgreement = { doc, customer: b.customer, name: b.name, title: b.title, us };
    const row = (
      await db.query<{ id: string; signed_at: Date; signed_enc: string }>("INSERT INTO hipaa_agreements (business_id, user_id, version, signed_enc) VALUES ($1,$2,$3,$4) RETURNING id, signed_at, signed_enc", [
        m.businessId, m.userId, doc.version, crypto.encrypt(JSON.stringify(signed)),
      ])
    ).rows[0]!;
    await recordAudit(db, { action: "hipaa_agreement.sign", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hipaa_agreement", resourceId: row.id, ip: req.ip, metadata: { version: doc.version } });
    // A copy by email. It holds no client information; a failure doesn't undo the signature, and the page says so.
    let emailed = false;
    try {
      const mail = await codeMailSettings(db, crypto, config, m.userId);
      const to = (await db.query<{ e: string }>("SELECT email_enc AS e FROM users WHERE id = $1", [m.userId])).rows[0]!.e;
      if (mail) {
        const on = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(row.signed_at);
        const text = `Business Associate Agreement (HIPAA)\n\n${hipaaAgreementText(doc)}\n\nSigned electronically on ${on}\n\nFor us: ${us.signer}, ${us.title}, ${us.company}\nFor Customer: ${b.name}, ${b.title}, ${b.customer}\n\nYou can read and print it any time in the app: More, HIPAA agreement.`;
        const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        await sendMail(mail, crypto.decrypt(to), "Your signed HIPAA agreement with No SAS Business", text, text.split("\n\n").map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join(""));
        emailed = true;
      }
    } catch {
      emailed = false;
    }
    return reply.status(201).send({ signed: signedView(row), emailed });
  });

  // ---- Our side (the No SAS Business admin only) ----
  async function admin(req: Parameters<typeof requireAuth>[0]) {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(403, "forbidden");
    return auth;
  }
  const adminView = async () => {
    const latest = (await db.query("SELECT DISTINCT ON (business_id) id, business_id, signed_enc, signed_at FROM hipaa_agreements ORDER BY business_id, signed_at DESC")).rows;
    const waiting = [];
    for (const b of (await db.query<{ id: string; name: string }>("SELECT id, name FROM businesses WHERE hipaa AND closed_at IS NULL ORDER BY created_at")).rows) {
      if (await agreementNeed(db, b.id)) waiting.push({ id: b.id, name: b.name });
    }
    return {
      us: await agreementUs(db, crypto),
      signed: latest.map((r) => ({ id: r.id as string, ...signedView(r) })).sort((a, b) => b.at.localeCompare(a.at)),
      waiting,
    };
  };

  app.get("/api/platform/hipaa-agreement", async (req) => {
    const auth = await admin(req);
    await recordAudit(db, { action: "platform.hipaa_agreements_view", outcome: "success", actorUserId: auth.userId, ip: req.ip });
    return adminView();
  });

  /** Saves our side and starts asking businesses to sign; null stops asking (signatures already given stay). */
  app.put("/api/platform/hipaa-agreement", async (req) => {
    const auth = await admin(req);
    const { us } = z
      .object({
        us: z.object({ company: line("Enter the legal name."), address: z.string().trim().min(5, "Enter the mailing address.").max(300), signer: line("Enter who signs for No SAS Business."), title: line("Enter their title, like Owner.", 80) }).nullable(),
      })
      .parse(req.body);
    await db.query("UPDATE platform_settings SET hipaa_agreement_enc = $1, updated_at = now()", [us ? crypto.encrypt(JSON.stringify(us)) : null]);
    await recordAudit(db, { action: "platform.hipaa_agreement_save", outcome: "success", actorUserId: auth.userId, ip: req.ip, metadata: { on: !!us } });
    return adminView();
  });
}
