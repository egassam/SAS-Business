import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { ENDED_TABLES, DEDUPED_TABLES, MOVED_TABLES } from "../src/routes/client-merge.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function practice() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, as = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: as } : { ...H, cookie: as }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 9000 })).json().id as string;
  const book = async (clientId: string, date: string) =>
    (await req("POST", "/appointments", { staffUserId: ownerId, clientId, serviceId: svc, date, startMinute: 600, durationMinutes: 60, allowOutsideHours: true })).json().id as string;
  return { cookie, businessId, ownerId, req, svc, book };
}

describe("merging two client records", () => {
  it("moves the duplicate's visits, credit and prices to the kept client, fills in missing contact details, and removes the duplicate", async () => {
    const t = await practice();
    // The owner's record, misspelled, with a phone; the online booking made a second record with an email.
    const kept = (await t.req("POST", "/clients", { name: "Jamy Rivera", phone: "785-555-0101" })).json().id as string;
    const dup = (await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).json().id as string;
    const today = utcToday();
    await t.book(kept, plusDays(today, -14));
    const dupVisit = await t.book(dup, plusDays(today, 7));
    // A signed note on the duplicate's visit: locked, but it moves with the client.
    const noteId = (await t.req("POST", "/notes", { clientId: dup, appointmentId: dupVisit, visitDate: plusDays(today, 7), content: { subjective: "Fake note", areas: [] } })).json().id as string;
    expect((await t.req("POST", `/notes/${noteId}/sign`)).statusCode).toBe(200);
    expect((await t.req("POST", `/clients/${dup}/credit`, { kind: "received", amountCents: 2500, method: "zelle", note: "Paid ahead" })).statusCode).toBe(201);
    // The same own price on both: the kept client's stays.
    for (const [id, cents] of [[kept, 8000], [dup, 7000]] as const) {
      await db.query("INSERT INTO client_prices (business_id, client_id, item_kind, item_id, price_cents) VALUES ($1,$2,'service',$3,$4)", [t.businessId, id, t.svc, cents]);
    }

    const res = await t.req("POST", `/clients/${kept}/merge`, { duplicateId: dup });
    expect(res.statusCode, res.body).toBe(200);

    const visits = (await t.req("GET", `/appointments?from=${plusDays(today, -30)}&to=${plusDays(today, 30)}`)).json().visits;
    expect(visits.map((v: { clientId: string }) => v.clientId)).toEqual([kept, kept]);
    expect((await t.req("GET", `/clients/${kept}/credit`)).json().balanceCents).toBe(2500);
    const moved = (await db.query("SELECT client_id, signed_at FROM soap_notes WHERE id = $1", [noteId])).rows[0];
    expect(moved.client_id).toBe(kept);
    expect(moved.signed_at).not.toBeNull();
    const prices = (await db.query("SELECT client_id, price_cents FROM client_prices WHERE business_id = $1", [t.businessId])).rows;
    expect(prices).toEqual([{ client_id: kept, price_cents: 8000 }]);
    // The name the owner typed stays; the email comes over from the duplicate.
    const clients = (await t.req("GET", "/clients")).json().clients;
    expect(clients).toEqual([expect.objectContaining({ id: kept, name: "Jamy Rivera", phone: "785-555-0101", email: "jamie@example.com" })]);
    expect((await db.query("SELECT 1 FROM clients WHERE id = $1", [dup])).rowCount).toBe(0);

    // The activity log has ids and counts only.
    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'client.merge'", [t.businessId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].resource_id).toBe(kept);
    expect(audit[0].metadata).toMatchObject({ mergedClientId: dup });
    expect(JSON.stringify(audit)).not.toMatch(/Jam|example\.com|785/);
  });

  it("refuses the same client twice, a client of another business, and anyone but the owner", async () => {
    const t = await practice();
    const other = await practice();
    const a = (await t.req("POST", "/clients", { name: "Sam Lee" })).json().id as string;
    const b = (await t.req("POST", "/clients", { name: "Sam Lea" })).json().id as string;
    const elsewhere = (await other.req("POST", "/clients", { name: "Sam Lee" })).json().id as string;
    expect((await t.req("POST", `/clients/${a}/merge`, { duplicateId: a })).statusCode).toBe(400);
    expect((await t.req("POST", `/clients/${a}/merge`, { duplicateId: elsewhere })).statusCode).toBe(404);
    expect((await db.query("SELECT 1 FROM clients WHERE id = $1", [elsewhere])).rowCount).toBe(1);
    // A provider on the team (not an owner or admin) can't merge.
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    expect((await t.req("POST", `/clients/${a}/merge`, { duplicateId: b }, staff.cookie)).statusCode).toBe(403);
    expect((await db.query("SELECT count(*)::int AS n FROM clients WHERE id = ANY($1::uuid[])", [[a, b]])).rows[0].n).toBe(2);
  });

  it("the merge setting lets a locked record change its client only, and only from the duplicate", async () => {
    const t = await practice();
    const a = (await t.req("POST", "/clients", { name: "Sam Lee" })).json().id as string;
    const b = (await t.req("POST", "/clients", { name: "Sam Lea" })).json().id as string;
    await t.req("POST", `/clients/${b}/credit`, { kind: "received", amountCents: 1000, method: "cash" });
    const c = await db.connect();
    try {
      const tryIt = async (sql: string, setting: string) => {
        await c.query("BEGIN");
        try {
          await c.query("SELECT set_config('sas.merging_client', $1, true)", [setting]);
          await c.query(sql, [a, b]);
          return "ok";
        } catch (e) {
          return (e as Error).message;
        } finally {
          await c.query("ROLLBACK");
        }
      };
      expect(await tryIt("UPDATE client_credit_entries SET client_id = $1 WHERE client_id = $2", b)).toBe("ok");
      expect(await tryIt("UPDATE client_credit_entries SET client_id = $1, amount_cents = 1 WHERE client_id = $2", b)).toMatch(/never changed/);
      expect(await tryIt("UPDATE client_credit_entries SET client_id = $1 WHERE client_id = $2", a)).toMatch(/never changed/);
      expect(await tryIt("UPDATE client_credit_entries SET client_id = $1 WHERE client_id = $2", "")).toMatch(/never changed/);
      expect(await tryIt("DELETE FROM client_credit_entries WHERE client_id = $2 AND $1::uuid IS NOT NULL", b)).toMatch(/never changed/);
    } finally {
      c.release();
    }
  });

  it("handles every table that points to a client", async () => {
    const fks = (
      await db.query(
        `SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
          WHERE c.contype = 'f' AND c.confrelid = 'clients'::regclass AND conrelid::regclass::text <> 'clients'`,
      )
    ).rows.map((r) => r.t);
    const handled = [...MOVED_TABLES, ...Object.keys(DEDUPED_TABLES), ...ENDED_TABLES];
    for (const t of fks) expect(handled).toContain(t);
  });
});
