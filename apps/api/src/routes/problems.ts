import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { redactPhi } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import { systemMailSettings } from "../code-mail.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { sendMail } from "../email.js";
import { isPlatformAdmin } from "../platform-billing.js";
import { servicesDown } from "../service-health.js";
import { PLATFORM_CONTACT } from "./data.js";

const PER_DAY = 20;

/** The screen's path with ids, tokens and dates taken out, so nothing in it points to a client. */
export function screenPattern(path: string): string {
  const parts = path.split(/[?#]/)[0]!.split("/").map((p) => (p === "" || (/^[a-z][a-z-]{0,39}$/.test(p) && !/^[a-f-]{16,}$/.test(p)) ? p : ":id"));
  return parts.join("/").slice(0, 200) || "/";
}

/**
 * Report a problem (review idea 20): anyone on a team writes what went wrong; the No SAS Business admin reads and
 * answers it in the app. Messages and answers are encrypted, and emails only say there's something to read.
 * Also what isn't working right now (review idea 21).
 */
export function registerProblems(app: FastifyInstance, { db, crypto, config }: { db: Db; crypto: FieldCrypto; config: Config }): void {
  const admin = async (req: FastifyRequest) => {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(403, "forbidden");
    return auth;
  };
  const base = (req: FastifyRequest) => config.PUBLIC_URL ?? `${req.protocol}://${req.host}`;
  /** A line with a link and no details; quietly nothing when the app's own email isn't set up. */
  const tell = async (to: string, subject: string, line: string, link: string) => {
    const mail = systemMailSettings(config);
    if (!mail) return;
    await sendMail(mail, to, subject, `${line}\n\n${link}`, `<p>${line}</p><p><a href="${link}">Open No SAS Business</a></p>`).catch(() => undefined);
  };

  // Not under /api/businesses/:id, so a business whose plan ended can still ask for help.
  app.post("/api/problem-reports", async (req, reply) => {
    const b = z
      .object({ businessId: z.uuid(), screen: z.string().max(500).default("/"), message: z.string().trim().min(5, "Say what went wrong.").max(2000, "Keep it to 2,000 characters.") })
      .parse(req.body);
    const m = await requireMembership(db, req, b.businessId, null);
    const today = Number((await db.query("SELECT count(*) FROM problem_reports WHERE user_id = $1 AND created_at > now() - interval '1 day'", [m.userId])).rows[0].count);
    if (today >= PER_DAY) throw new HttpError(429, "too_many", `You've sent ${PER_DAY} reports today. Email ${PLATFORM_CONTACT} for anything else.`);
    // Phone numbers, emails and the like are taken out: nobody needs them to fix a screen.
    const id = (
      await db.query<{ id: string }>("INSERT INTO problem_reports (business_id, user_id, screen, message_enc) VALUES ($1,$2,$3,$4) RETURNING id", [
        m.businessId, m.userId, screenPattern(b.screen), crypto.encrypt(redactPhi(b.message).text),
      ])
    ).rows[0]!.id;
    await recordAudit(db, { action: "problem.report", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "problem_report", resourceId: id, ip: req.ip });
    void tell(PLATFORM_CONTACT, "A problem was reported in No SAS Business", "Someone reported a problem in the app.", `${base(req)}/problem-reports`);
    return reply.status(201).send({ id });
  });

  /** The reports this person sent from this business, with any answers. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/problem-reports/mine", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const rows = (await db.query("SELECT * FROM problem_reports WHERE business_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 50", [m.businessId, m.userId])).rows;
    await recordAudit(db, { action: "problem.list_mine", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: rows.length } });
    return { reports: rows.map((r) => ({ id: r.id, screen: r.screen, message: crypto.decrypt(r.message_enc), answer: r.answer_enc ? crypto.decrypt(r.answer_enc) : null, state: r.state, createdAt: r.created_at })) };
  });

  // ---- The No SAS Business admin ----
  app.get("/api/platform/problem-reports", async (req) => {
    const auth = await admin(req);
    const rows = (
      await db.query(
        `SELECT p.*, COALESCE(b.display_name, b.name) AS business, m.role FROM problem_reports p JOIN businesses b ON b.id = p.business_id
           LEFT JOIN memberships m ON m.business_id = p.business_id AND m.user_id = p.user_id
          ORDER BY p.state = 'done', p.created_at DESC LIMIT 300`,
      )
    ).rows;
    const notice = (await db.query("SELECT message, created_at FROM platform_notices WHERE ended_at IS NULL ORDER BY created_at DESC LIMIT 1")).rows[0];
    await recordAudit(db, { action: "platform.problems_view", outcome: "success", actorUserId: auth.userId, ip: req.ip, metadata: { count: rows.length } });
    return {
      reports: rows.map((r) => ({
        id: r.id, business: r.business, role: r.role ?? null, screen: r.screen, message: crypto.decrypt(r.message_enc), answer: r.answer_enc ? crypto.decrypt(r.answer_enc) : "", state: r.state, createdAt: r.created_at,
      })),
      notice: notice ? { message: notice.message, since: notice.created_at } : null,
    };
  });

  app.put<{ Params: { reportId: string } }>("/api/platform/problem-reports/:reportId", async (req) => {
    const auth = await admin(req);
    const id = z.uuid().safeParse(req.params.reportId);
    if (!id.success) throw new HttpError(404, "not_found");
    const b = z.object({ answer: z.string().trim().max(2000).default(""), done: z.boolean() }).parse(req.body);
    const old = (await db.query("SELECT p.*, u.email_enc FROM problem_reports p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = $1", [id.data])).rows[0];
    if (!old) throw new HttpError(404, "not_found");
    const answer = b.answer ? redactPhi(b.answer).text : "";
    const isNew = !!answer && answer !== (old.answer_enc ? crypto.decrypt(old.answer_enc) : "");
    await db.query("UPDATE problem_reports SET answer_enc = $2, state = $3, answered_by = $4, answered_at = CASE WHEN $5 THEN now() ELSE answered_at END WHERE id = $1", [
      id.data, answer ? crypto.encrypt(answer) : null, b.done ? "done" : "open", auth.userId, isNew,
    ]);
    await recordAudit(db, { action: "problem.answer", outcome: "success", actorUserId: auth.userId, businessId: old.business_id, resourceType: "problem_report", resourceId: id.data, ip: req.ip, metadata: { done: b.done, answered: isNew } });
    if (isNew && old.email_enc) void tell(crypto.decrypt(old.email_enc), "An answer to the problem you reported", "There's an answer to the problem you reported in No SAS Business.", `${base(req)}/report-problem`);
    return { ok: true };
  });

  /** A notice on every business's screens ("We're fixing..."), until it's taken down. Never about a client. */
  app.put("/api/platform/notice", async (req) => {
    const auth = await admin(req);
    const { message } = z.object({ message: z.string().trim().max(300, "Keep it to 300 characters.").nullable() }).parse(req.body);
    await db.query("UPDATE platform_notices SET ended_at = now() WHERE ended_at IS NULL");
    if (message) await db.query("INSERT INTO platform_notices (message, created_by) VALUES ($1,$2)", [message, auth.userId]);
    await recordAudit(db, { action: "platform.notice_update", outcome: "success", actorUserId: auth.userId, ip: req.ip, metadata: { on: !!message } });
    return { ok: true };
  });

  /** What isn't working right now, for the notice at the top of every screen. Holds nothing about clients. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/service-status", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const notice = (await db.query("SELECT message FROM platform_notices WHERE ended_at IS NULL ORDER BY created_at DESC LIMIT 1")).rows[0];
    return { down: await servicesDown(db, m.businessId), notice: (notice?.message as string | undefined) ?? null };
  });
}
