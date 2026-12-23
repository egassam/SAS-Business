import { NON_PROVIDER_ROLES, type Role } from "@sas/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, confirmItsYou, requireMembership, type MembershipContext } from "../auth.js";
import { HIDDEN_CLIENT, canSeeClient, seesFullClient } from "../client-access.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendMail } from "../email.js";

/**
 * Emergency (break-glass) access, HIPAA 164.312(a)(2)(ii). Each provider sees only their
 * own clients. When that stands in the way of care (covering for a provider who is out,
 * a client who needs care right now), a provider can open another provider's client:
 *  - they find the client (by name, or from a "Busy" visit on the schedule),
 *  - pick a reason, tick that they understand, and type their password (and two-step code),
 *  - the client's whole record opens to them for EMERGENCY_HOURS, or until they end it,
 *  - owners and admins are emailed (no client details), and every view is recorded,
 *  - an owner or admin reviews each use afterwards (Activity log).
 * It never makes them the client's provider: they can't change who the client shares with.
 */
export const EMERGENCY_HOURS = 4;

export const EMERGENCY_REASONS = ["covering", "urgent_care", "client_request", "other"] as const;
export type EmergencyReason = (typeof EMERGENCY_REASONS)[number];

/** Who may open emergency access: providers (not the front desk or a bookkeeper). */
export function mayUseEmergency(role: Role): boolean {
  return !NON_PROVIDER_ROLES.includes(role);
}

/** The email to owners and admins: who, when and why, never which client or anything about health. */
export function emergencyEmail(v: { businessName: string; personName: string; when: string; reason: EmergencyReason }): { subject: string; text: string; html: string } {
  const why: Record<EmergencyReason, string> = {
    covering: "covering for the client's provider",
    urgent_care: "the client needed care right away",
    client_request: "the client asked, and their provider couldn't be reached",
    other: "another reason they wrote down",
  };
  const subject = "Emergency access was used";
  const lines = [
    `${v.personName} used emergency access in ${v.businessName} on ${v.when}, to open the record of a client who isn't theirs. The reason they gave: ${why[v.reason]}.`,
    `The record stays open to them for up to ${EMERGENCY_HOURS} hours, and everything they look at is recorded.`,
    "Please review it: open No SAS Business, More, Activity log, Emergency access. If it wasn't needed, talk with them and follow your privacy policy.",
    "This email has no client information in it.",
  ];
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { subject, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join("") };
}

export async function registerEmergency(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; config: Config }) {
  const { db, crypto, config } = deps;
  const limited = { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } };
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
  const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Someone";

  /** A provider in this business (the only roles that may open emergency access). */
  async function provider(req: Parameters<typeof requireMembership>[1], businessId: string): Promise<MembershipContext> {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!mayUseEmergency(m.role)) throw new HttpError(403, "forbidden", "Emergency access is for providers.");
    return m;
  }

  /** The client's providers' first names (to tell two clients with the same name apart). */
  async function providersOf(clientIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!clientIds.length) return out;
    const { rows } = await db.query<{ client_id: string; name_enc: string }>(
      "SELECT a.client_id, u.name_enc FROM client_access a JOIN users u ON u.id = a.user_id WHERE a.client_id = ANY($1) AND a.kind = 'provider' AND a.revoked_at IS NULL ORDER BY a.created_at",
      [clientIds],
    );
    for (const r of rows) out.set(r.client_id, [...(out.get(r.client_id) ?? []), firstName(dec(r.name_enc))]);
    return out;
  }

  /** The person's open emergency access (for banners): which clients, until when. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/emergency-access/open", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const { rows } = await db.query(
      "SELECT id, client_id, expires_at FROM emergency_access WHERE business_id = $1 AND user_id = $2 AND ended_at IS NULL AND expires_at > now() ORDER BY started_at",
      [m.businessId, m.userId],
    );
    return { hours: EMERGENCY_HOURS, open: rows.map((r) => ({ id: r.id, clientId: r.client_id, expiresAt: new Date(r.expires_at).toISOString() })) };
  });

  /**
   * Finds a client who isn't the person's own, by name (at least 3 letters), or the client
   * of a visit on the schedule. Only names (and their providers' first names) come back, and
   * the search is recorded with a count only.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/emergency-access/find", limited, async (req) => {
    const m = await provider(req, req.params.id);
    const b = z
      .object({ query: z.string().trim().max(120).optional(), appointmentId: z.uuid().optional() })
      .refine((v) => (v.query?.length ?? 0) >= 3 || v.appointmentId, { message: "Type at least 3 letters of the client's name." })
      .parse(req.body);
    let rows: Array<{ id: string; name_enc: string }>;
    if (b.appointmentId) {
      rows = (
        await db.query(
          "SELECT c.id, c.name_enc FROM appointments a JOIN clients c ON c.id = a.client_id WHERE a.id = $1 AND a.business_id = $2 AND a.cancelled_at IS NULL AND c.archived_at IS NULL",
          [b.appointmentId, m.businessId],
        )
      ).rows;
    } else {
      rows = (await db.query("SELECT id, name_enc FROM clients WHERE business_id = $1 AND archived_at IS NULL", [m.businessId])).rows;
      const q = b.query!.toLowerCase();
      rows = rows.filter((r) => dec(r.name_enc).toLowerCase().includes(q));
    }
    // Only clients the person can't already open (their own are on the Clients screen).
    const hidden: typeof rows = [];
    for (const r of rows) if (!(await seesFullClient(db, m.businessId, m.userId, r.id))) hidden.push(r);
    const found = hidden.map((r) => ({ id: r.id, name: dec(r.name_enc) })).sort((x, y) => x.name.localeCompare(y.name)).slice(0, 10);
    const providers = await providersOf(found.map((c) => c.id));
    await recordAudit(db, {
      action: "emergency_access.find", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip,
      metadata: { count: found.length, by: b.appointmentId ? "visit" : "name" },
    });
    return {
      clients: found.map((c) => ({ ...c, providers: providers.get(c.id) ?? [] })),
      /** The visit's client is already the person's own. */
      alreadyYours: !!b.appointmentId && rows.length > 0 && hidden.length === 0,
    };
  });

  /** Opens emergency access to one client. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/emergency-access", limited, async (req, reply) => {
    const m = await provider(req, req.params.id);
    const b = z
      .object({
        clientId: z.uuid(),
        reason: z.enum(EMERGENCY_REASONS),
        note: z.string().trim().max(500).optional().default(""),
        confirm: z.literal(true),
        password: z.string().max(128),
        code: z.string().max(10).optional(),
      })
      .parse(req.body);
    if (b.reason === "other" && !b.note) throw new HttpError(400, "invalid_input", "Write down why you need this client's record.");
    const audit = (outcome: "success" | "denied", metadata: Record<string, string>, resourceId?: string) =>
      recordAudit(db, { action: "emergency_access.start", outcome, actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ...(resourceId ? { resourceId } : {}), ip: req.ip, metadata });
    await confirmItsYou(db, crypto, m.userId, b, (reason) => audit("denied", { reason }));
    const c = (await db.query("SELECT id FROM clients WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [b.clientId, m.businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    // Already open: keep it (it isn't extended, so the time limit means something).
    const open = (
      await db.query("SELECT id, expires_at FROM emergency_access WHERE client_id = $1 AND user_id = $2 AND ended_at IS NULL AND expires_at > now()", [c.id, m.userId])
    ).rows[0];
    if (open) return { id: open.id, clientId: c.id, expiresAt: new Date(open.expires_at).toISOString() };
    if (await seesFullClient(db, m.businessId, m.userId, c.id)) throw new HttpError(409, "already_yours", "You can already open this client from Clients.");
    const row = (
      await db.query(
        `INSERT INTO emergency_access (business_id, client_id, user_id, reason, note_enc, expires_at)
         VALUES ($1,$2,$3,$4,$5, now() + make_interval(hours => $6)) RETURNING id, started_at, expires_at`,
        [m.businessId, c.id, m.userId, b.reason, b.note ? crypto.encrypt(b.note) : null, EMERGENCY_HOURS],
      )
    ).rows[0];
    await audit("success", { reason: b.reason, accessId: row.id }, c.id);
    void notifyOwners(m, b.reason, new Date(row.started_at)).catch(() => {
      // The use still shows in the Activity log for review.
    });
    return reply.status(201).send({ id: row.id, clientId: c.id, expiresAt: new Date(row.expires_at).toISOString() });
  });

  /** Emails the business's owners and admins (other than the person) from its own mailbox. */
  async function notifyOwners(m: MembershipContext, reason: EmergencyReason, at: Date): Promise<number> {
    const mail = await mailSettings(db, crypto, m.businessId);
    if (!mail) return 0;
    const b = (await db.query("SELECT name, display_name, timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const person = (await db.query("SELECT name_enc FROM users WHERE id = $1", [m.userId])).rows[0];
    const people = (
      await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role IN ('owner','admin') AND m.user_id <> $2", [
        m.businessId, m.userId,
      ])
    ).rows;
    let when: string;
    try {
      when = at.toLocaleString("en-US", { timeZone: b.timezone, dateStyle: "long", timeStyle: "short" });
    } catch {
      when = at.toUTCString();
    }
    const email = emergencyEmail({ businessName: b.display_name || b.name, personName: dec(person.name_enc) || "A team member", when, reason });
    let sent = 0;
    for (const p of people) {
      try {
        await sendMail(mail, dec(p.email_enc), email.subject, email.text, email.html);
        sent += 1;
      } catch {
        // Shown for review in the Activity log either way.
      }
    }
    return sent;
  }

  /** Ends emergency access early: the person themself, or an owner or admin. */
  app.post<{ Params: { id: string; accessId: string } }>("/api/businesses/:id/emergency-access/:accessId/end", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const id = z.uuid().safeParse(req.params.accessId);
    if (!id.success) throw new HttpError(404, "not_found");
    const isReviewer = m.role === "owner" || m.role === "admin";
    const r = (
      await db.query(
        `UPDATE emergency_access SET ended_at = now(), ended_by = $3
          WHERE id = $1 AND business_id = $2 AND ended_at IS NULL AND (user_id = $3 OR $4) RETURNING client_id`,
        [id.data, m.businessId, m.userId, isReviewer],
      )
    ).rows[0];
    if (r) {
      await recordAudit(db, { action: "emergency_access.end", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: r.client_id, ip: req.ip, metadata: { accessId: id.data } });
    } else {
      const mine = await db.query("SELECT 1 FROM emergency_access WHERE id = $1 AND business_id = $2 AND (user_id = $3 OR $4)", [id.data, m.businessId, m.userId, isReviewer]);
      if (!mine.rowCount) throw new HttpError(404, "not_found");
    }
    return { ended: true };
  });

  /**
   * Every use of emergency access, for review (owners and admins): who, when, why, how long,
   * how many times they opened the client's information, and whether it was reviewed. The
   * client's name only if the reviewer may see that client; otherwise their providers.
   */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/emergency-access", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "audit:read");
    const { rows } = await db.query(
      `SELECT ea.*, u.name_enc AS person_enc, r.name_enc AS reviewer_enc, c.name_enc AS client_enc,
              (SELECT count(*)::int FROM audit_events e WHERE e.business_id = ea.business_id AND e.actor_user_id = ea.user_id AND (e.resource_id = ea.client_id::text OR e.resource_id IN (SELECT n.id::text FROM soap_notes n WHERE n.client_id = ea.client_id) OR e.resource_id IN (SELECT t.id::text FROM training_visits t WHERE t.client_id = ea.client_id) OR e.resource_id IN (SELECT f.id::text FROM intake_forms f WHERE f.client_id = ea.client_id))
                  AND e.outcome = 'success' AND e.action NOT LIKE 'emergency_access.%'
                  AND e.occurred_at >= ea.started_at AND e.occurred_at <= LEAST(COALESCE(ea.ended_at, ea.expires_at), ea.expires_at)) AS views
         FROM emergency_access ea JOIN users u ON u.id = ea.user_id JOIN clients c ON c.id = ea.client_id LEFT JOIN users r ON r.id = ea.reviewed_by
        WHERE ea.business_id = $1 AND (ea.reviewed_at IS NULL OR ea.started_at > now() - interval '180 days')
        ORDER BY ea.started_at DESC LIMIT 200`,
      [m.businessId],
    );
    const providers = await providersOf([...new Set(rows.map((r) => r.client_id as string))]);
    const reviewers = Number((await db.query("SELECT count(*)::int AS n FROM memberships WHERE business_id = $1 AND role IN ('owner','admin')", [m.businessId])).rows[0].n);
    const uses = [];
    for (const r of rows) {
      const seen = await canSeeClient(db, m.businessId, m.userId, r.client_id);
      const end = r.ended_at && new Date(r.ended_at) < new Date(r.expires_at) ? r.ended_at : r.expires_at;
      uses.push({
        id: r.id as string,
        person: dec(r.person_enc),
        isYou: r.user_id === m.userId,
        client: seen ? dec(r.client_enc) : HIDDEN_CLIENT,
        clientId: seen ? (r.client_id as string) : null,
        providers: providers.get(r.client_id) ?? [],
        reason: r.reason as EmergencyReason,
        note: dec(r.note_enc),
        startedAt: new Date(r.started_at).toISOString(),
        endsAt: new Date(end).toISOString(),
        open: !r.ended_at && new Date(r.expires_at) > new Date(),
        views: r.views as number,
        review: r.review as "appropriate" | "follow_up" | null,
        reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
        reviewer: r.reviewer_enc ? dec(r.reviewer_enc) : null,
        // Someone else reviews a use, unless nobody else can.
        canReview: !r.reviewed_at && (r.user_id !== m.userId || reviewers < 2),
      });
    }
    await recordAudit(db, { action: "emergency_access.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: uses.length } });
    return { hours: EMERGENCY_HOURS, toReview: uses.filter((u) => !u.review).length, uses };
  });

  /** Records an owner's or admin's review of one use: it was appropriate, or needs follow-up. */
  app.post<{ Params: { id: string; accessId: string } }>("/api/businesses/:id/emergency-access/:accessId/review", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "audit:read");
    const id = z.uuid().safeParse(req.params.accessId);
    if (!id.success) throw new HttpError(404, "not_found");
    const { review } = z.object({ review: z.enum(["appropriate", "follow_up"]) }).parse(req.body);
    const r = (await db.query("SELECT user_id, client_id, reviewed_at FROM emergency_access WHERE id = $1 AND business_id = $2", [id.data, m.businessId])).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    if (r.reviewed_at) throw new HttpError(409, "already_reviewed", "This was already reviewed.");
    if (r.user_id === m.userId) {
      const others = (await db.query("SELECT 1 FROM memberships WHERE business_id = $1 AND role IN ('owner','admin') AND user_id <> $2", [m.businessId, m.userId])).rowCount;
      if (others) throw new HttpError(403, "own_use", "Another owner or admin reviews your own emergency access.");
    }
    await db.query("UPDATE emergency_access SET reviewed_at = now(), reviewed_by = $2, review = $3 WHERE id = $1", [id.data, m.userId, review]);
    await recordAudit(db, {
      action: "emergency_access.review", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: r.client_id, ip: req.ip,
      metadata: { accessId: id.data, review },
    });
    return { reviewed: true };
  });
}
