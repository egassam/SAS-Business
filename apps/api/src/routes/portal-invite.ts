import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { reachBy } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { acceptsReplies, mailSettings, sendClientMail } from "../email.js";
import { takeLease } from "../jobs.js";
import { portalInviteUrl } from "../portal-link.js";

/**
 * Client portal invitations (owner, 2026-12-14: "send an email to individual clients with the
 * portal so I can have people try it out before I send to all"). The owner chose:
 * - Testing: only invited clients can sign in; the link stays out of other emails and pages.
 * - Invites are sent from the client's page, one at a time, with set wording and an optional
 *   personal note (not stored).
 * - When the portal is open to everyone, "Invite all clients" emails every client with an
 *   email address who hasn't been invited yet (one email per address; a family shares one).
 *
 * HIPAA: the email names the business and links to the portal's sign-in page only (no visit,
 * service or health details). The personal note is the business's own words, sent once and not
 * kept. Every invitation is in the activity log with ids only.
 */

type PortalMode = "off" | "testing" | "everyone";

interface InviteBusiness {
  name: string;
  phone: string | null;
  phoneVia: string | null;
  mode: PortalMode;
}

async function inviteBusiness(db: Pick<Db, "query">, businessId: string): Promise<InviteBusiness> {
  const b = (
    await db.query("SELECT name, display_name, contact_phone, phone_contact, portal_enabled, portal_testing, booking_slug, closed_at FROM businesses WHERE id = $1", [businessId])
  ).rows[0];
  const mode: PortalMode = !b?.portal_enabled || !b.booking_slug || b.closed_at ? "off" : b.portal_testing ? "testing" : "everyone";
  return { name: b?.display_name || b?.name || "", phone: b?.contact_phone ?? null, phoneVia: b?.phone_contact ?? null, mode };
}

/** The invitation email. Plain wording the owner can't change; their note goes above it. */
export function portalInviteEmail(v: { business: string; clientName: string; link: string; note?: string; testing: boolean; canReply: boolean; phone?: string | null; phoneVia?: string | null }) {
  const first = v.clientName.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const note = v.note?.trim() ?? "";
  const subject = `Your client portal at ${v.business}`;
  const what = "see your appointments and change or cancel them, fill in forms, see receipts, pay anything you owe, and choose which emails you get";
  const howTo = "To sign in, enter this email address and we'll email you a 6-digit code. No password needed.";
  const first2 = v.testing
    ? `You're one of the first to try ${v.business}'s new client portal.${v.canReply ? " Reply to this email and tell us what you think." : ""}`
    : `${v.business} has a client portal.`;
  const contact = v.phone ? ` If you have questions, ${reachBy(v.phoneVia, v.phone)}.` : "";
  const text = `Hi ${first},\n\n${note ? `${note}\n\n` : ""}${first2} There you can ${what}.\n\n${v.link}\n\n${howTo}${contact}\n\n${v.business}`;
  const html =
    `<p>Hi ${esc(first)},</p>` +
    (note ? `<p>${esc(note).replace(/\r?\n/g, "<br>")}</p>` : "") +
    `<p>${esc(first2)} There you can ${esc(what)}.</p>` +
    `<p><a href="${esc(v.link)}">Open my client portal</a></p>` +
    `<p>${esc(howTo)}${esc(contact)}</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

export function registerPortalInvites(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; publicUrl?: string }): void {
  const { db, crypto, publicUrl } = deps;
  const clientParams = z.object({ id: z.uuid(), clientId: z.uuid() });

  /** The portal's address for the email: the hosted address, else the one staff use the app from. */
  async function linkFor(req: FastifyRequest, businessId: string): Promise<string> {
    const url = await portalInviteUrl(db, businessId, publicUrl);
    if (url) return url;
    const slug = (await db.query<{ booking_slug: string }>("SELECT booking_slug FROM businesses WHERE id = $1", [businessId])).rows[0]!.booking_slug;
    return `${req.protocol}://${req.host}/portal/${slug}`;
  }

  /** Whether the portal is on (and in testing), and when this client was last invited. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/portal-invite", async (req) => {
    const p = clientParams.parse(req.params);
    const m = await requireMembership(db, req, p.id, "phi:read");
    await requireClient(db, m, p.clientId);
    const b = await inviteBusiness(db, m.businessId);
    const last = (
      await db.query<{ sent_at: Date }>("SELECT sent_at FROM portal_invites WHERE business_id = $1 AND client_id = $2 AND status = 'sent' ORDER BY sent_at DESC LIMIT 1", [m.businessId, p.clientId])
    ).rows[0];
    return { portal: b.mode, invitedAt: last ? last.sent_at.toISOString() : null };
  });

  /** Emails one client an invitation, with the owner's optional note. */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/portal-invite", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const p = clientParams.parse(req.params);
    const m = await requireMembership(db, req, p.id, "phi:write");
    await requireClient(db, m, p.clientId);
    const body = z.object({ note: z.string().max(600, "Keep the note under 600 characters.").optional() }).parse(req.body ?? {});
    const b = await inviteBusiness(db, m.businessId);
    if (b.mode === "off") throw new HttpError(400, "portal_off", "Turn on the client portal first (More, Online booking).");
    const client = (await db.query("SELECT name_enc, email_enc FROM clients WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [p.clientId, m.businessId])).rows[0];
    if (!client) throw new HttpError(404, "not_found");
    if (!client.email_enc) throw new HttpError(400, "no_email", "This client has no email address. Add one above first.");
    const mail = await mailSettings(db, crypto, m.businessId);
    if (!mail) throw new HttpError(400, "no_mailbox", "Set up Email and reminders first (More, Email and reminders).");
    const link = await linkFor(req, m.businessId);
    const msg = portalInviteEmail({
      business: b.name, clientName: crypto.decrypt(client.name_enc), link, note: body.note, testing: b.mode === "testing", canReply: acceptsReplies(mail), phone: b.phone, phoneVia: b.phoneVia,
    });
    const invite = (
      await db.query<{ id: string }>("INSERT INTO portal_invites (business_id, client_id, source, link, status, attempts, created_by) VALUES ($1,$2,'one',$3,'sending',1,$4) RETURNING id", [
        m.businessId, p.clientId, link, m.userId,
      ])
    ).rows[0]!.id;
    const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, status, attempts) VALUES ($1,'portal_invite',$2,'sending',1) RETURNING id", [m.businessId, p.clientId])).rows[0]!.id;
    try {
      await sendClientMail(mail, crypto.decrypt(client.email_enc), msg.subject, msg.text, msg.html);
    } catch {
      await db.query("UPDATE portal_invites SET status = 'failed' WHERE id = $1", [invite]);
      await db.query("UPDATE email_log SET status = 'failed', error = 'portal invitation could not be sent' WHERE id = $1", [log]);
      await recordAudit(db, { action: "portal.invite_sent", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: p.clientId, ip: req.ip });
      throw new HttpError(502, "email_failed", "The invitation couldn't be sent. Check More, Email and reminders, then try again.");
    }
    const sentAt = (await db.query<{ sent_at: Date }>("UPDATE portal_invites SET status = 'sent', sent_at = now() WHERE id = $1 RETURNING sent_at", [invite])).rows[0]!.sent_at;
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    await recordAudit(db, {
      action: "portal.invite_sent", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: p.clientId, ip: req.ip,
      metadata: { source: "one", note: Boolean(body.note?.trim()), testing: b.mode === "testing" },
    });
    return { invitedAt: sentAt.toISOString() };
  });

  /** The clients "Invite all clients" would email (one per email address), and invitations on their way. */
  async function notYetInvited(businessId: string): Promise<string[]> {
    const rows = (
      await db.query<{ id: string; email_enc: string; invited: boolean }>(
        `SELECT c.id, c.email_enc,
                EXISTS (SELECT 1 FROM portal_invites pi WHERE pi.client_id = c.id AND pi.status IN ('pending','sending','sent')) AS invited
           FROM clients c WHERE c.business_id = $1 AND c.email_enc IS NOT NULL AND c.archived_at IS NULL ORDER BY c.created_at`,
        [businessId],
      )
    ).rows;
    const done = new Set<string>();
    const emails = rows.map((r) => crypto.decrypt(r.email_enc).trim().toLowerCase());
    // An address already invited (through any of its clients) isn't emailed again.
    rows.forEach((r, i) => {
      if (r.invited) done.add(emails[i]!);
    });
    const out: string[] = [];
    rows.forEach((r, i) => {
      const e = emails[i]!;
      if (!e || done.has(e)) return;
      done.add(e);
      out.push(r.id);
    });
    return out;
  }

  app.get<{ Params: { id: string } }>("/api/businesses/:id/portal/invites", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const counts = (
      await db.query<{ status: string; n: string }>("SELECT status, COUNT(*) AS n FROM portal_invites WHERE business_id = $1 GROUP BY status", [m.businessId])
    ).rows;
    const n = (s: string) => Number(counts.find((c) => c.status === s)?.n ?? 0);
    return { toInvite: (await notYetInvited(m.businessId)).length, sending: n("pending") + n("sending"), sent: n("sent"), failed: n("failed") };
  });

  /** Queues the invitation for every client not yet invited; the background job sends them. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/portal/invite-all", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = await inviteBusiness(db, m.businessId);
    if (b.mode !== "everyone") throw new HttpError(400, "portal_not_open", "Open the client portal to everyone first, then invite all clients.");
    if (!(await mailSettings(db, crypto, m.businessId))) throw new HttpError(400, "no_mailbox", "Set up Email and reminders first (More, Email and reminders).");
    const ids = await notYetInvited(m.businessId);
    const link = await linkFor(req, m.businessId);
    if (ids.length) {
      await db.query(
        "INSERT INTO portal_invites (business_id, client_id, source, link, created_by) SELECT $1, id, 'all', $3, $4 FROM unnest($2::uuid[]) AS id",
        [m.businessId, ids, link, m.userId],
      );
    }
    await recordAudit(db, { action: "portal.invite_all", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { queued: ids.length } });
    // Start now; the background job carries on with the rest.
    void sendPortalInviteBatch(db, crypto).catch(() => {});
    return { queued: ids.length };
  });
}

/**
 * Sends queued "Invite all clients" emails, a batch at a time (from the background job). Each is
 * claimed before it is sent, so two copies of the app never send the same one.
 */
export async function sendPortalInviteBatch(db: Db, crypto: FieldCrypto, limit = 40): Promise<{ sent: number; failed: number }> {
  const holder = `portal-invites:${randomUUID()}`;
  if (!(await takeLease(db, holder, 300, "portal-invite-sender"))) return { sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  try {
    // Only one batch runs at a time (the lease), so its own rows left mid-send were cut off by a stop:
    // send them again. A single invitation is sent by its request; one stuck that long never went.
    await db.query("UPDATE portal_invites SET status = 'pending' WHERE status = 'sending' AND source = 'all'");
    await db.query("UPDATE portal_invites SET status = 'failed' WHERE status = 'sending' AND source = 'one' AND created_at < now() - interval '10 minutes'");
    const batch = (
      await db.query<{ id: string; business_id: string; client_id: string; link: string }>(
        `UPDATE portal_invites SET status = 'sending', attempts = attempts + 1
          WHERE id IN (SELECT pi.id FROM portal_invites pi JOIN businesses b ON b.id = pi.business_id
                        WHERE pi.status = 'pending' AND b.closed_at IS NULL ORDER BY pi.created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
          RETURNING id, business_id, client_id, link`,
        [limit],
      )
    ).rows;
    for (const inv of batch) {
      const b = await inviteBusiness(db, inv.business_id);
      const mail = await mailSettings(db, crypto, inv.business_id);
      const cl = (await db.query("SELECT name_enc, email_enc FROM clients WHERE id = $1 AND archived_at IS NULL", [inv.client_id])).rows[0];
      // The portal was turned off or the client's email removed since: nothing is sent.
      if (b.mode === "off" || !cl?.email_enc) {
        await db.query("UPDATE portal_invites SET status = 'skipped' WHERE id = $1", [inv.id]);
        continue;
      }
      if (!mail) {
        await db.query("UPDATE portal_invites SET status = 'pending' WHERE id = $1", [inv.id]); // email was turned off; try again later
        continue;
      }
      const msg = portalInviteEmail({ business: b.name, clientName: crypto.decrypt(cl.name_enc), link: inv.link, testing: b.mode === "testing", canReply: acceptsReplies(mail), phone: b.phone, phoneVia: b.phoneVia });
      try {
        await sendClientMail(mail, crypto.decrypt(cl.email_enc), msg.subject, msg.text, msg.html);
        await db.query("UPDATE portal_invites SET status = 'sent', sent_at = now() WHERE id = $1", [inv.id]);
        await db.query("INSERT INTO email_log (business_id, kind, client_id, status, attempts, sent_at) VALUES ($1,'portal_invite',$2,'sent',1,now())", [inv.business_id, inv.client_id]);
        await recordAudit(db, { action: "portal.invite_sent", outcome: "success", businessId: inv.business_id, resourceType: "client", resourceId: inv.client_id, metadata: { source: "all" } });
        sent++;
      } catch {
        const again = (await db.query<{ attempts: number }>("SELECT attempts FROM portal_invites WHERE id = $1", [inv.id])).rows[0]!.attempts < 3;
        await db.query("UPDATE portal_invites SET status = $2 WHERE id = $1", [inv.id, again ? "pending" : "failed"]);
        if (!again) {
          await db.query("INSERT INTO email_log (business_id, kind, client_id, status, attempts, error) VALUES ($1,'portal_invite',$2,'failed',3,'portal invitation could not be sent')", [inv.business_id, inv.client_id]);
          await recordAudit(db, { action: "portal.invite_sent", outcome: "failure", businessId: inv.business_id, resourceType: "client", resourceId: inv.client_id, metadata: { source: "all" } });
        }
        failed++;
      }
    }
    return { sent, failed };
  } finally {
    await db.query("DELETE FROM job_leases WHERE name = 'portal-invite-sender' AND holder = $1", [holder]);
  }
}
