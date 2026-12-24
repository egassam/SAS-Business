import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { canSeeClient, requireClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { copyAccess } from "../family.js";
import { inTransaction } from "./scheduling.js";

const MAX_STUDENTS = 20;
const name = z.string().trim().min(1, "Enter the name.").max(120);

/** Parents and their students (owner, 2026-12-24): "parent with students". Every link or change is in the audit log, ids only. */
export async function registerFamily(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  type P = { Params: { id: string; clientId: string } };
  const at = "/api/businesses/:id/clients/:clientId";

  async function view(m: { businessId: string; userId: string }, clientId: string) {
    const c = (
      await db.query<{ parent_id: string | null; name_enc: string | null }>("SELECT c.parent_id, p.name_enc FROM clients c LEFT JOIN clients p ON p.id = c.parent_id WHERE c.id = $1", [clientId])
    ).rows[0]!;
    const students = [];
    for (const s of (await db.query<{ id: string; name_enc: string }>("SELECT id, name_enc FROM clients WHERE parent_id = $1 AND archived_at IS NULL ORDER BY created_at", [clientId])).rows) {
      if (await canSeeClient(db, m.businessId, m.userId, s.id)) students.push({ id: s.id, name: crypto.decrypt(s.name_enc) });
    }
    return {
      parent: c.parent_id ? { id: c.parent_id, name: crypto.decrypt(c.name_enc!), open: await canSeeClient(db, m.businessId, m.userId, c.parent_id) } : null,
      students,
    };
  }

  /** The database refuses a second level, or someone being their own parent. */
  const nested = (err: unknown): never => {
    if ((err as { code?: string }).code === "23514") throw new HttpError(409, "already_family", "One of them already has a parent or students here, so they can't be linked this way.");
    throw err;
  };

  app.get<P>(`${at}/family`, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    await requireClient(db, m, req.params.clientId);
    const v = await view(m, req.params.clientId);
    await recordAudit(db, { action: "client.family_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return v;
  });

  /** Adds a student under this parent: a new one, or someone already on the client list. */
  app.post<P>(`${at}/students`, async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const parentId = req.params.clientId;
    await requireClient(db, m, parentId);
    const b = z.union([z.object({ studentId: z.uuid() }).strict(), z.object({ name }).strict()]).parse(req.body);
    if ("studentId" in b) await requireClient(db, m, b.studentId);
    const studentId = await inTransaction(db, async (c) => {
      const have = (await c.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM clients WHERE parent_id = $1", [parentId])).rows[0]!.n;
      if (have >= MAX_STUDENTS) throw new HttpError(400, "invalid_input", `A parent can have up to ${MAX_STUDENTS} students here.`);
      if ("studentId" in b) {
        const r = await c.query("UPDATE clients SET parent_id = $3 WHERE id = $2 AND business_id = $1 AND parent_id IS NULL AND archived_at IS NULL", [m.businessId, b.studentId, parentId]).catch(nested);
        if (!r.rowCount) throw new HttpError(409, "already_family", "They already have a parent here. Take that link off first.");
        return b.studentId;
      }
      const id = (await c.query<{ id: string }>("INSERT INTO clients (business_id, name_enc, parent_id) VALUES ($1,$2,$3) RETURNING id", [m.businessId, crypto.encrypt(b.name), parentId]).catch(nested)).rows[0]!.id;
      await copyAccess(c, m.businessId, parentId, id, m.userId);
      return id;
    });
    await recordAudit(db, { action: "studentId" in b ? "client.family_link" : "client.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: studentId, ip: req.ip, metadata: { parentId } });
    return reply.status(201).send({ id: studentId, ...(await view(m, parentId)) });
  });

  /** Sets this student's parent: a new record with the student's own phone and email unless given, or someone on the list. */
  app.post<P>(`${at}/parent`, async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const studentId = req.params.clientId;
    await requireClient(db, m, studentId);
    const b = z.union([z.object({ parentId: z.uuid() }).strict(), z.object({ name, phone: z.string().trim().max(40).default(""), email: z.union([z.literal(""), z.email("Enter a valid email.").max(254)]).default("") }).strict()]).parse(req.body);
    if ("parentId" in b) await requireClient(db, m, b.parentId);
    const parentId = await inTransaction(db, async (c) => {
      let id: string;
      if ("parentId" in b) id = b.parentId;
      else {
        id = (
          await c.query<{ id: string }>(
            `INSERT INTO clients (business_id, name_enc, phone_enc, email_enc, text_ok, text_ok_at, text_ok_source)
             SELECT business_id, $2, COALESCE($3, phone_enc), COALESCE($4, email_enc), text_ok AND $3::text IS NULL, text_ok_at, text_ok_source FROM clients WHERE id = $1 RETURNING id`,
            [studentId, crypto.encrypt(b.name), b.phone ? crypto.encrypt(b.phone) : null, b.email ? crypto.encrypt(b.email) : null],
          )
        ).rows[0]!.id;
        await copyAccess(c, m.businessId, studentId, id, m.userId);
      }
      const r = await c.query("UPDATE clients SET parent_id = $3 WHERE id = $2 AND business_id = $1 AND parent_id IS NULL AND archived_at IS NULL", [m.businessId, studentId, id]).catch(nested);
      if (!r.rowCount) throw new HttpError(409, "already_family", "They already have a parent here. Take that link off first.");
      return id;
    });
    if (!("parentId" in b)) await recordAudit(db, { action: "client.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: parentId, ip: req.ip });
    await recordAudit(db, { action: "client.family_link", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: studentId, ip: req.ip, metadata: { parentId } });
    return reply.status(201).send(await view(m, studentId));
  });

  /** Takes the link off (an adult student on their own). They keep the phone and email they have now. */
  app.delete<P>(`${at}/parent`, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    await requireClient(db, m, req.params.clientId);
    const r = await db.query("UPDATE clients SET parent_id = NULL WHERE id = $1 AND business_id = $2 AND parent_id IS NOT NULL", [req.params.clientId, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.family_unlink", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return view(m, req.params.clientId);
  });
}
