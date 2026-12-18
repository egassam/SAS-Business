import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for nosasbusiness.com: answers the export with the sign-ups, only for its key.
let siteKey = "";
let siteDown = false;
const SIGNUPS = [
  { name: "Sam Lee", email: "sam@example.com", businessType: "Shop or retail", joinedAt: "2026-12-02T15:00:00.000Z" },
  { name: "Jamie Rivera", email: "jamie@example.com", businessType: "Massage or bodywork", joinedAt: "2026-12-01T15:00:00.000Z" },
];
const site: Server = createServer((req, res) => {
  if (siteDown) return res.writeHead(500).end("oops");
  if (req.url !== "/api/early-list/export") return res.writeHead(404).end();
  if (!siteKey || req.headers.authorization !== `Bearer ${siteKey}`) return res.writeHead(401, { "content-type": "application/json" }).end('{"error":"no"}');
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ signups: SIGNUPS }));
});

let app: FastifyInstance;
let plain: FastifyInstance;
let db: Db;
beforeAll(async () => {
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const port = (site.address() as AddressInfo).port;
  ({ app, db } = await setupApp({ EARLY_LIST_URL: `http://127.0.0.1:${port}` }));
  ({ app: plain } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await plain.close();
  await db.end();
  site.close();
});

async function setup(a = app) {
  const { cookie } = await signUp(a);
  const businessId = (await a.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "No SAS", templateId: "massage", timezone: "America/Chicago" } })).json().id;
  await db.query("UPDATE businesses SET require_mfa = false, plan_status = 'comped' WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere; No SAS Business's own business
  const req = (method: "GET" | "POST" | "DELETE", url: string, c = cookie) =>
    a.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(method === "POST" ? { payload: {} } : {}) });
  const member = async (role: string) => {
    const u = await signUp(a);
    const uid = (await a.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, uid, role]);
    return u.cookie;
  };
  return { businessId, req, member };
}

describe("early list page", () => {
  it("makes a key once, then reads the website's list with it", async () => {
    const t = await setup();
    expect((await app.inject({ method: "GET", url: "/api/meta" })).json().earlyList).toBe(true);
    expect((await t.req("GET", "/early-list")).json()).toEqual({ connected: false, site: expect.stringMatching(/^127\.0\.0\.1:/), signups: [] });

    const key = (await t.req("POST", "/early-list/key")).json().key as string;
    expect(key.length).toBeGreaterThanOrEqual(40);
    const stored = (await db.query("SELECT early_list_key_enc AS k FROM businesses WHERE id = $1", [t.businessId])).rows[0].k;
    expect(stored).not.toContain(key); // kept encrypted

    // Not saved on the website yet.
    const mismatch = await t.req("GET", "/early-list");
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().message).toContain("EARLY_LIST_KEY");

    siteKey = key;
    const ok = (await t.req("GET", "/early-list")).json();
    expect(ok).toMatchObject({ connected: true, signups: SIGNUPS });
    const audit = (await db.query("SELECT outcome, metadata FROM audit_events WHERE business_id = $1 AND action = 'early_list.view' ORDER BY occurred_at", [t.businessId])).rows;
    expect(audit.map((r) => r.outcome)).toEqual(["denied", "success"]);
    expect(JSON.stringify(audit)).not.toContain("example.com"); // counts only, no emails
    expect(audit[1].metadata).toEqual({ count: 2 });

    siteDown = true;
    expect((await t.req("GET", "/early-list")).statusCode).toBe(502);
    siteDown = false;

    // Taking the key away disconnects it.
    expect((await t.req("DELETE", "/early-list/key")).statusCode).toBe(200);
    expect((await t.req("GET", "/early-list")).json().connected).toBe(false);
  });

  it("is only for the owner", async () => {
    const t = await setup();
    for (const role of ["front_desk", "staff"]) {
      const c = await t.member(role);
      expect((await t.req("GET", "/early-list", c)).statusCode).toBe(403);
      expect((await t.req("POST", "/early-list/key", c)).statusCode).toBe(403);
    }
  });

  it("is only in No SAS Business's own business, not any other business's", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET plan_status = 'none' WHERE id = $1", [t.businessId]);
    expect((await t.req("GET", "/early-list")).statusCode).toBe(404);
    expect((await t.req("POST", "/early-list/key")).statusCode).toBe(404);
    expect((await t.req("DELETE", "/early-list/key")).statusCode).toBe(404);
  });

  it("isn't there on an install without the website set", async () => {
    expect((await plain.inject({ method: "GET", url: "/api/meta" })).json().earlyList).toBe(false);
    const t = await setup(plain);
    expect((await t.req("GET", "/early-list")).statusCode).toBe(404);
    expect((await t.req("POST", "/early-list/key")).statusCode).toBe(404);
  });
});
