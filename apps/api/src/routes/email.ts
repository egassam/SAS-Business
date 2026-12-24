import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PHONE_VIA, redactPhi } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailErrorText, mailSettings, sendMail } from "../email.js";
import { OFFERS_TEXTS } from "../texting.js";
import { HIDDEN_CLIENT, requireClient, visibleClientIds } from "../client-access.js";

export async function registerEmail(app: FastifyInstance, { db, crypto, textingAvailable = false }: { db: Db; crypto: FieldCrypto; textingAvailable?: boolean }): Promise<void> {
  app.get<{ Params: { id: string } }>("/api/businesses/:id/email/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    const b = (
      await db.query(
        `SELECT smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, email_from_name, email_from_address, email_replies_read, contact_phone, phone_contact, reminders_enabled, reminder_hours, text_reminders, text_number_id, (SELECT t.status FROM texting_addons t WHERE t.business_id = businesses.id) AS texting_status
           FROM businesses WHERE id = $1`,
        [m.businessId],
      )
    ).rows[0];
    return {
      host: b.smtp_host ?? "",
      port: b.smtp_port ?? 465,
      secure: b.smtp_secure,
      user: b.smtp_user ?? "",
      hasPassword: !!b.smtp_pass_enc, // the password itself is never sent back
      fromName: b.email_from_name ?? "",
      fromAddress: b.email_from_address ?? "",
      repliesRead: b.email_replies_read,
      contactPhone: b.contact_phone ?? "",
      /** How clients may use that number: call, text only, or call or text. */
      phoneVia: b.phone_contact,
      remindersEnabled: b.reminders_enabled,
      reminderHours: b.reminder_hours,
      /** Text reminders for clients who agreed to texts (owner, 2026-12-10). */
      textReminders: b.text_reminders,
      /** Whether this business has its own texting number (one number, one business). */
      hasTextNumber: !!b.text_number_id && OFFERS_TEXTS.includes(b.texting_status),
      /** Whether texts are being sent yet (the carriers approve the number first). */
      textingAvailable: textingAvailable && b.texting_status === "on",
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/email/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    const b = z
      .object({
        host: z.string().trim().max(200).regex(/^[a-zA-Z0-9.-]*$/, "Enter a mail server name like smtp.gmail.com."),
        port: z.number().int().min(1).max(65535),
        secure: z.boolean(),
        user: z.string().trim().max(254),
        /** Leave out to keep the saved password. */
        password: z.string().max(200).optional(),
        fromName: z.string().trim().max(120),
        fromAddress: z.union([z.literal(""), z.email().max(254)]),
        /** Leave out to keep the saved choice. */
        repliesRead: z.boolean().optional(),
        contactPhone: z.string().trim().max(40),
        /** Leave out to keep the saved choice. */
        phoneVia: z.enum(PHONE_VIA).optional(),
        remindersEnabled: z.boolean(),
        reminderHours: z.number().int().min(1).max(72),
        /** Leave out to keep the saved choice. */
        textReminders: z.boolean().optional(),
      })
      .parse(req.body);
    if (b.remindersEnabled && (!b.host || !b.fromAddress)) throw new HttpError(400, "invalid_input", "Set up the email account before turning reminders on.");
    await db.query(
      `UPDATE businesses SET smtp_host = $2, smtp_port = $3, smtp_secure = $4, smtp_user = $5, email_from_name = $6, email_from_address = $7,
         contact_phone = $8, reminders_enabled = $9, reminder_hours = $10, email_replies_read = COALESCE($11, email_replies_read)${b.password !== undefined ? ", smtp_pass_enc = $12" : ""} WHERE id = $1`,
      [
        m.businessId, b.host || null, b.port, b.secure, b.user || null, b.fromName || null, b.fromAddress || null, b.contactPhone || null,
        b.remindersEnabled, b.reminderHours, b.repliesRead ?? null, ...(b.password !== undefined ? [b.password ? crypto.encrypt(b.password) : null] : []),
      ],
    );
    if (b.phoneVia) await db.query("UPDATE businesses SET phone_contact = $2 WHERE id = $1", [m.businessId, b.phoneVia]);
    if (b.textReminders !== undefined) await db.query("UPDATE businesses SET text_reminders = $2 WHERE id = $1", [m.businessId, b.textReminders]);
    await recordAudit(db, { action: "email.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { reminders: b.remindersEnabled, repliesRead: b.repliesRead ?? null, texts: b.textReminders ?? null } });
    return { ok: true };
  });

  /** Sends a test email to check the account works. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/email/test", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    const { to } = z.object({ to: z.email() }).parse(req.body);
    const s = await mailSettings(db, crypto, m.businessId);
    if (!s) throw new HttpError(400, "invalid_input", "Save the email account first.");
    try {
      await sendMail(s, to, "No SAS Business test email", "Your email is set up. Appointment reminders can now be sent from this address.", "<p>Your email is set up. Appointment reminders can now be sent from this address.</p>");
    } catch (err) {
      await recordAudit(db, { action: "email.test", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
      throw new HttpError(400, "email_failed", mailErrorText(err));
    }
    await recordAudit(db, { action: "email.test", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { ok: true };
  });

  /** Recent emails: what was sent or failed (no message contents). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/email/log", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { rows } = await db.query(
      `SELECT l.kind, l.status, l.visit_date, l.error, l.created_at, l.sent_at, l.client_id, c.name_enc FROM email_log l LEFT JOIN clients c ON c.id = l.client_id
        WHERE l.business_id = $1 ORDER BY l.created_at DESC LIMIT 50`,
      [m.businessId],
    );
    const visible = await visibleClientIds(db, m.businessId, m.userId);
    await recordAudit(db, { action: "email_log.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "email_log", ip: req.ip, metadata: { count: rows.length } });
    return {
      emails: rows.map((r) => ({
        kind: r.kind, status: r.status, visitDate: r.visit_date, error: r.error, createdAt: r.created_at, sentAt: r.sent_at,
        clientName: r.name_enc ? (visible.has(r.client_id) ? crypto.decrypt(r.name_enc) : HIDDEN_CLIENT) : null,
      })),
    };
  });

  /** Recent texts: what was sent, failed or refused (no message text, no phone numbers). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/texts/log", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { rows } = await db.query(
      `SELECT l.kind, l.status, l.visit_date, l.error, l.created_at, l.sent_at, l.client_id, c.name_enc FROM text_log l LEFT JOIN clients c ON c.id = l.client_id
        WHERE l.business_id = $1 ORDER BY l.created_at DESC LIMIT 50`,
      [m.businessId],
    );
    const visible = await visibleClientIds(db, m.businessId, m.userId);
    await recordAudit(db, { action: "text_log.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "text_log", ip: req.ip, metadata: { count: rows.length } });
    return {
      texts: rows.map((r) => ({
        kind: r.kind, status: r.status, visitDate: r.visit_date, error: r.error, createdAt: r.created_at, sentAt: r.sent_at,
        clientName: r.name_enc ? (visible.has(r.client_id) ? crypto.decrypt(r.name_enc) : HIDDEN_CLIENT) : null,
      })),
    };
  });

  /**
   * Records that a client agreed (or no longer agrees) to text reminders. Staff tick it only after the client
   * says yes; when and how is kept, as carriers can ask for proof of consent.
   */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/texts", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const { ok } = z.object({ ok: z.boolean() }).parse(req.body);
    await requireClient(db, m, req.params.clientId);
    const r = await db.query(
      ok
        ? "UPDATE clients SET text_ok = true, text_ok_at = now(), text_ok_source = 'staff' WHERE id = $2 AND business_id = $1"
        : "UPDATE clients SET text_ok = false WHERE id = $2 AND business_id = $1",
      [m.businessId, z.uuid().parse(req.params.clientId)],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.text_consent", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { source: "staff", ok } });
    return { ok };
  });

  /** Turns reminders on or off for one client. */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/reminders", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await requireClient(db, m, req.params.clientId);
    const r = await db.query("UPDATE clients SET email_reminders = $3 WHERE id = $2 AND business_id = $1", [m.businessId, z.uuid().parse(req.params.clientId), enabled]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.reminders_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return { enabled };
  });
}
