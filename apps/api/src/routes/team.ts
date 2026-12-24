import { guessServices } from "../beauty.js";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { HEALTH_PARTS, defaultStaffAgreement, SPECIALTY_IDS, brandPalette, getSpecialty, utcToZoned } from "@sas/core";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendMail } from "../email.js";
import { isPractice } from "../practice.js";

const INVITE_DAYS = 14;
const roleSchema = z.enum(["admin", "manager", "staff", "bookkeeper", "accountant", "front_desk"], { message: "Choose a role." });
/** Roles without a specialty (not providers). */
const noSpecialty = (role: string) => role === "bookkeeper" || role === "accountant" || role === "front_desk";
const specialtySchema = z.enum(SPECIALTY_IDS as [string, ...string[]], { message: "Choose what they do." });
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

/**
 * Turns on what someone new needs: a health-care provider makes the business follow the health-care rules (two-step
 * sign-in) and brings the health parts (intake forms, SOAP notes, statements); a personal trainer brings the training forms, a
 * teacher the lessons, and a lash, brow or waxing artist the beauty form.
 */
const PARTS_FOR: Record<string, string[]> = { personal_training: ["training"], tutor: ["lessons"], music_teacher: ["lessons"], lash_brow: ["beauty"], waxing: ["beauty"] };
async function turnOnParts(c: Pick<PoolClient, "query">, businessId: string, specialtyId: string): Promise<void> {
  const health = getSpecialty(specialtyId)?.healthcare === true;
  const parts = health ? HEALTH_PARTS : (PARTS_FOR[specialtyId] ?? []);
  if (!parts.length) return;
  await c.query("UPDATE businesses SET healthcare = healthcare OR $2, menu_off = ARRAY(SELECT x FROM unnest(menu_off) x WHERE x <> ALL($3::text[])) WHERE id = $1", [businessId, health, parts]);
  await guessServices(c, businessId, (await c.query<{ id: string }>("SELECT id FROM services WHERE business_id = $1 AND specialty = $2", [businessId, specialtyId])).rows.map((r) => r.id));
}

/**
 * Adds a specialty's usual services to a business, once (if it has none for that
 * specialty yet). Prices start at $0 for the business to set; online booking is off
 * for them until the business turns it on (when the person has working hours).
 */
export async function addSpecialtyServices(c: Pick<PoolClient, "query">, businessId: string, specialtyId: string): Promise<number> {
  const s = getSpecialty(specialtyId);
  if (!s || !s.services.length) return 0;
  if ((await c.query("SELECT 1 FROM services WHERE business_id = $1 AND specialty = $2 LIMIT 1", [businessId, s.id])).rowCount) return 0;
  for (const svc of s.services) {
    await c.query("INSERT INTO services (business_id, name, duration_minutes, price_cents, specialty, bookable) VALUES ($1,$2,$3,0,$4,false)", [businessId, svc.name, svc.duration, s.id]);
  }
  await guessServices(c, businessId, (await c.query<{ id: string }>("SELECT id FROM services WHERE business_id = $1 AND specialty = $2", [businessId, s.id])).rows.map((r) => r.id));
  return s.services.length;
}

/** The team: invite people of any specialty with one click, see who is on it, change or remove them. */
export async function registerTeam(
  app: FastifyInstance,
  { db, crypto, onTeamChange }: { db: Db; crypto: FieldCrypto; /** Someone joined or left: the plan's user count changes. */ onTeamChange?: (businessId: string) => void },
): Promise<void> {
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");

  app.get<{ Params: { id: string } }>("/api/businesses/:id/team", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const members = (
      await db.query(
        "SELECT u.id, u.name_enc, u.email_enc, m.role, m.specialty, m.created_at, m.agreement_signed_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 ORDER BY m.created_at",
        [m.businessId],
      )
    ).rows;
    const invites = (
      await db.query(
        // started: an account made with the invited email that never joined any business (sign-up not finished).
        `SELECT i.id, i.email_enc, i.name_enc, i.role, i.specialty, i.expires_at,
                (SELECT u.created_at FROM users u WHERE u.email_lookup = i.email_lookup
                   AND NOT EXISTS (SELECT 1 FROM memberships ms WHERE ms.user_id = u.id)) AS started_at
           FROM team_invitations i
          WHERE i.business_id = $1 AND i.accepted_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`,
        [m.businessId],
      )
    ).rows;
    return {
      members: members.map((r) => ({ userId: r.id, name: dec(r.name_enc), email: dec(r.email_enc), role: r.role, specialty: r.specialty, joinedAt: new Date(r.created_at).toISOString(), isYou: r.id === m.userId, agreementSignedAt: r.agreement_signed_at ? new Date(r.agreement_signed_at).toISOString() : null })),
      invites: invites.map((r) => ({ id: r.id, email: dec(r.email_enc), name: dec(r.name_enc), role: r.role, specialty: r.specialty, expiresAt: new Date(r.expires_at).toISOString(), signUpStartedAt: r.started_at ? new Date(r.started_at).toISOString() : null })),
    };
  });

  /**
   * Removes an account someone started from this business's invitation but never finished
   * (it belongs to no business at all), so they can start again from the same link.
   * Only such accounts: anyone on any team is never touched.
   */
  app.post<{ Params: { id: string; inviteId: string } }>("/api/businesses/:id/team/invites/:inviteId/remove-unfinished", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const id = uuidParam(req.params.inviteId);
    const client = await db.connect();
    let removed: string | undefined;
    try {
      await client.query("BEGIN");
      const inv = (await client.query<{ email_enc: string }>("SELECT email_enc FROM team_invitations WHERE id = $1 AND business_id = $2 AND accepted_at IS NULL AND cancelled_at IS NULL", [id, m.businessId])).rows[0];
      if (!inv) throw new HttpError(404, "not_found");
      removed = (
        await client.query<{ id: string }>(
          "DELETE FROM users u WHERE u.email_lookup = ANY($1) AND NOT EXISTS (SELECT 1 FROM memberships ms WHERE ms.user_id = u.id) RETURNING u.id",
          [crypto.lookups(crypto.decrypt(inv.email_enc))],
        )
      ).rows[0]?.id;
      if (!removed) throw new HttpError(409, "no_unfinished_account", "There's no unfinished sign-up for this invitation.");
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      // Anything that still points to the account (it did something in the app) keeps it.
      if ((err as { code?: string }).code === "23503") throw new HttpError(409, "account_in_use", "That account can't be removed because it has already been used in the app.");
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "team.unfinished_signup_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: removed, ip: req.ip, metadata: { invitationId: id } });
    return { ok: true };
  });

  /** One click: invites a person and adds their specialty's services. Returns the link's token once. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/team/invites", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const b = z
      .object({
        name: z.string().trim().max(120).default(""),
        email: z.email("Enter their email address.").max(254),
        /** "owner" only in the practice business (each tester gets everything, owner 2026-12-17). */
        role: z.union([roleSchema, z.literal("owner")]),
        specialty: specialtySchema.nullable().optional(),
        emailTo: z.object({ base: z.url().max(300) }).optional(),
      })
      .parse(req.body);
    if (b.role === "owner" && !(await isPractice(db, m.businessId))) throw new HttpError(400, "invalid_input", "Choose a role.");
    if (b.role !== "owner" && !noSpecialty(b.role) && !b.specialty) throw new HttpError(400, "invalid_input", "Choose what they do.");
    const email = b.email.trim().toLowerCase();
    const lookup = crypto.lookup(email);
    const already = await db.query("SELECT 1 FROM memberships ms JOIN users u ON u.id = ms.user_id WHERE ms.business_id = $1 AND u.email_lookup = ANY($2)", [m.businessId, crypto.lookups(email)]);
    if (already.rowCount) throw new HttpError(409, "already_member", "That person is already on your team.");
    const token = randomToken(32);
    const specialty = noSpecialty(b.role) ? null : (b.specialty ?? null);
    const client = await db.connect();
    let id: string;
    let expiresAt: Date;
    let servicesAdded = 0;
    try {
      await client.query("BEGIN");
      // A new invitation replaces an earlier one for the same email.
      await client.query("UPDATE team_invitations SET cancelled_at = now() WHERE business_id = $1 AND email_lookup = ANY($2) AND accepted_at IS NULL AND cancelled_at IS NULL", [m.businessId, crypto.lookups(email)]);
      const row = (
        await client.query<{ id: string; expires_at: Date }>(
          `INSERT INTO team_invitations (business_id, token_hash, email_lookup, email_enc, name_enc, role, specialty, expires_at, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7, now() + $8 * interval '1 day', $9) RETURNING id, expires_at`,
          [m.businessId, sha256(token), lookup, crypto.encrypt(email), b.name ? crypto.encrypt(b.name) : null, b.role, specialty, INVITE_DAYS, m.userId],
        )
      ).rows[0]!;
      id = row.id;
      expiresAt = row.expires_at;
      if (specialty) servicesAdded = await addSpecialtyServices(client, m.businessId, specialty);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    let emailed = false;
    if (b.emailTo) {
      const base = new URL(b.emailTo.base);
      if (!["http:", "https:"].includes(base.protocol)) throw new HttpError(400, "invalid_input", "Use the page's web address.");
      const mail = await mailSettings(db, crypto, m.businessId);
      if (!mail) throw new HttpError(400, "no_mailbox", "Set up Email and reminders first, or copy the link.");
      const biz = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [m.businessId])).rows[0];
      const msg = inviteEmail({ business: biz.display_name || biz.name, name: b.name, link: `${base.origin}/join#${token}`, days: INVITE_DAYS });
      const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, status, attempts) VALUES ($1,'invite','sending',1) RETURNING id", [m.businessId])).rows[0]!.id;
      try {
        await sendMail(mail, email, msg.subject, msg.text, msg.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
        emailed = true;
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'invitation could not be sent' WHERE id = $1", [log]);
      }
    }
    await recordAudit(db, {
      action: "team.invite", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "team_invitation", resourceId: id, ip: req.ip,
      metadata: { role: b.role, specialty, servicesAdded, emailed },
    });
    return reply.status(201).send({ id, token, expiresAt: expiresAt.toISOString(), servicesAdded, emailed });
  });

  app.post<{ Params: { id: string; inviteId: string } }>("/api/businesses/:id/team/invites/:inviteId/cancel", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const id = uuidParam(req.params.inviteId);
    const r = await db.query("UPDATE team_invitations SET cancelled_at = now() WHERE id = $1 AND business_id = $2 AND accepted_at IS NULL AND cancelled_at IS NULL", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "team.invite_cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "team_invitation", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /** Changes someone's role or specialty. The owner stays the owner. */
  app.put<{ Params: { id: string; userId: string } }>("/api/businesses/:id/team/members/:userId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const userId = uuidParam(req.params.userId);
    const b = z.object({ role: z.enum(["owner", "admin", "manager", "staff", "bookkeeper", "accountant", "front_desk"]), specialty: specialtySchema.nullable() }).parse(req.body);
    const cur = (await db.query<{ role: string; specialty: string | null }>("SELECT role, specialty FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, userId])).rows[0];
    if (!cur) throw new HttpError(404, "not_found");
    if ((cur.role === "owner") !== (b.role === "owner")) throw new HttpError(400, "invalid_input", "The owner stays the owner.");
    if (m.role !== "owner" && b.role === "admin" && cur.role !== "admin") throw new HttpError(403, "forbidden", "Only the owner can make someone an admin.");
    const specialty = noSpecialty(b.role) ? null : b.specialty;
    const client = await db.connect();
    let servicesAdded = 0;
    try {
      await client.query("BEGIN");
      // Someone newly made front desk signs the confidentiality agreement before seeing any client.
      await client.query(
        "UPDATE memberships SET role = $3, specialty = $4, agreement_signed_at = CASE WHEN $3 = 'front_desk' AND role <> 'front_desk' THEN NULL ELSE agreement_signed_at END WHERE business_id = $1 AND user_id = $2",
        [m.businessId, userId, b.role, specialty],
      );
      if (specialty) servicesAdded = await addSpecialtyServices(client, m.businessId, specialty);
      // Only when what they do changed: saving a role again never undoes the owner's choice in Modules.
      if (specialty && specialty !== cur.specialty) await turnOnParts(client, m.businessId, specialty);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "team.member_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: userId, ip: req.ip, metadata: { role: b.role, specialty } });
    return { ok: true, servicesAdded };
  });

  /** Removes someone from the team (their account stays). Not the owner, and not while they have visits coming up. */
  app.delete<{ Params: { id: string; userId: string } }>("/api/businesses/:id/team/members/:userId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const userId = uuidParam(req.params.userId);
    const cur = (await db.query<{ role: string }>("SELECT role FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, userId])).rows[0];
    if (!cur) throw new HttpError(404, "not_found");
    if (cur.role === "owner") throw new HttpError(400, "invalid_input", "The owner cannot be removed.");
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    const today = utcToZoned(Date.now(), tz).date;
    const upcoming = Number(
      (
        await db.query(`SELECT count(*) AS n FROM appointments WHERE business_id = $1 AND staff_user_id = $2 AND cancelled_at IS NULL AND ${mayOccurOnOrAfter("", 3)}`, [
          m.businessId, userId, today,
        ])
      ).rows[0].n,
    );
    if (upcoming) {
      throw new HttpError(409, "has_visits", `They have ${upcoming} upcoming ${upcoming === 1 ? "appointment" : "appointments or repeating series"}. Move them to someone else or cancel them first.`);
    }
    await db.query("DELETE FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, userId]);
    await db.query("DELETE FROM staff_hours WHERE business_id = $1 AND user_id = $2", [m.businessId, userId]);
    await recordAudit(db, { action: "team.member_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: userId, ip: req.ip, metadata: { role: cur.role } });
    onTeamChange?.(m.businessId);
    return { ok: true };
  });

  // ---- Confidentiality agreement (front desk) -----------------------------------------------
  /** The business's default wording (its own name in it). */
  const defaultText = async (businessId: string) =>
    defaultStaffAgreement((await db.query<{ n: string }>("SELECT COALESCE(display_name, name) AS n FROM businesses WHERE id = $1", [businessId])).rows[0]!.n);
  const agreementText = async (businessId: string) =>
    (await db.query<{ t: string | null }>("SELECT staff_agreement_text AS t FROM businesses WHERE id = $1", [businessId])).rows[0]!.t ?? (await defaultText(businessId));

  /** The agreement and whether this person has signed it (any member can read it). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/agreement", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const mine = (await db.query("SELECT agreement_signed_at FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId])).rows[0];
    const last = (await db.query("SELECT text, signed_name, signed_at FROM staff_agreements WHERE business_id = $1 AND user_id = $2 ORDER BY signed_at DESC LIMIT 1", [m.businessId, m.userId])).rows[0];
    return {
      required: m.role === "front_desk",
      signedAt: mine.agreement_signed_at ? new Date(mine.agreement_signed_at).toISOString() : null,
      text: await agreementText(m.businessId),
      signed: last ? { text: last.text, name: last.signed_name, at: new Date(last.signed_at).toISOString() } : null,
    };
  });

  /** Signs the agreement (typed full name). Front desk members see client details only after this. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/agreement/sign", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const { name, agreed } = z.object({ name: z.string().trim().min(2, "Type your full name to sign.").max(120), agreed: z.literal(true, { message: "Check the box to agree." }) }).parse(req.body);
    void agreed;
    const text = await agreementText(m.businessId);
    await db.query("INSERT INTO staff_agreements (business_id, user_id, text, signed_name) VALUES ($1,$2,$3,$4)", [m.businessId, m.userId, text, name]);
    await db.query("UPDATE memberships SET agreement_signed_at = now() WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId]);
    await recordAudit(db, { action: "team.agreement_sign", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: m.userId, ip: req.ip, metadata: { role: m.role } });
    return { ok: true };
  });

  /** The owner's wording. New signatures use it; signatures already given keep the wording that was signed. */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/agreement/text", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { text } = z.object({ text: z.string().trim().min(40, "Write the agreement (at least a sentence or two).").max(10_000) }).parse(req.body);
    const isDefault = text === (await defaultText(m.businessId));
    await db.query("UPDATE businesses SET staff_agreement_text = $2 WHERE id = $1", [m.businessId, isDefault ? null : text]);
    await recordAudit(db, { action: "team.agreement_text_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { custom: !isDefault } });
    return { ok: true };
  });

  // ---- The invited person's side ---------------------------------------------------------
  async function openInvite(token: string) {
    const r = (
      await db.query(
        `SELECT i.id, i.business_id, i.email_enc, i.email_lookup, i.name_enc, i.role, i.specialty, b.name, b.display_name, b.brand_color, b.logo, b.logo_mime
           FROM team_invitations i JOIN businesses b ON b.id = i.business_id
          WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now() AND b.closed_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, "invite_not_valid", "This invitation has expired or was already used. Ask for a new one.");
    return r;
  }

  app.post("/api/team/invite/open", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.body);
    const r = await openInvite(token);
    const specialty = getSpecialty(r.specialty);
    return {
      business: r.display_name || r.name,
      palette: r.brand_color ? brandPalette(r.brand_color) : null,
      logoDataUrl: r.logo_mime ? `data:${r.logo_mime};base64,${Buffer.from(r.logo).toString("base64")}` : null,
      email: crypto.decrypt(r.email_enc),
      name: dec(r.name_enc),
      role: r.role,
      specialtyTitle: specialty?.title ?? null,
    };
  });

  /** The signed-in person joins. Their account's email must be the invited one. */
  app.post("/api/team/invite/accept", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const auth = requireAuth(req);
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.body);
    const r = await openInvite(token);
    // Compared by the emails themselves (lookup hashes can differ while the data key is being changed).
    const me = (await db.query<{ email_enc: string }>("SELECT email_enc FROM users WHERE id = $1", [auth.userId])).rows[0]!;
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    if (!same(crypto.decrypt(me.email_enc), crypto.decrypt(r.email_enc))) {
      throw new HttpError(403, "wrong_account", `This invitation is for ${crypto.decrypt(r.email_enc)}. Sign in with that email, or create an account with it.`);
    }
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const claimed = await client.query("UPDATE team_invitations SET accepted_at = now(), accepted_by = $2 WHERE id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL RETURNING id", [r.id, auth.userId]);
      if (!claimed.rowCount) throw new HttpError(409, "invite_not_valid", "This invitation was already used.");
      const joined = await client.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [r.business_id, auth.userId, r.role, r.specialty]);
      if (!joined.rowCount) throw new HttpError(409, "already_member", "You are already on this team.");
      if (r.specialty) {
        await addSpecialtyServices(client, r.business_id, r.specialty);
        await turnOnParts(client, r.business_id, r.specialty);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "team.join", outcome: "success", actorUserId: auth.userId, businessId: r.business_id, resourceType: "team_invitation", resourceId: r.id, ip: req.ip, metadata: { role: r.role, specialty: r.specialty } });
    onTeamChange?.(r.business_id);
    return { ok: true, businessId: r.business_id };
  });
}

/** The invitation email. */
export function inviteEmail(v: { business: string; name: string; link: string; days: number }) {
  const first = v.name.split(/\s+/).filter(Boolean)[0] ?? "there";
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const subject = `${v.business} invited you to No SAS Business`;
  const text = `Hi ${first},\n\n${v.business} invited you to join their team on No SAS Business, where you will see your schedule, clients and notes.\n\nJoin here (the link works for ${v.days} days):\n${v.link}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p><strong>${esc(v.business)}</strong> invited you to join their team on No SAS Business, where you will see your schedule, clients and notes.</p><p><a href="${esc(v.link)}">Join the team</a> (the link works for ${v.days} days)</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}
