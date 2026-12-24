import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { deleteBusiness } from "../src/closing.js";
import { H, newBusiness, setupApp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
type Biz = Awaited<ReturnType<typeof newBusiness>>;
let admin: Biz;
const US = { company: "Fake Software Co", address: "1 Fake St\nTestville, KS 00000", signer: "Pat Fakeowner", title: "Owner" };

// "salon" with HIPAA on: the same rules as a health business, without two-step sign-in in the way.
const health = async () => {
  const b = await newBusiness(app, db, { templateId: "salon" });
  await db.query("UPDATE businesses SET hipaa = true WHERE id = $1", [b.id]);
  return b;
};
const platform = (method: "GET" | "PUT", payload?: object, cookie = admin.cookie) => app.inject({ method, url: "/api/platform/hipaa-agreement", headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
const state = async (b: Biz) => (await b.req("GET", "")).json().agreement;
const signing = (extra: object = {}) => ({ customer: "Fake Clinic LLC", name: "Test Owner", title: "Owner", agreed: true, version: "2026-12-24", ...extra });

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
  admin = await health();
  await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [admin.id]);
});
afterAll(async () => {
  await db.query("UPDATE platform_settings SET hipaa_agreement_enc = NULL");
  await app.close();
  await db.end();
});

describe("the HIPAA agreement (owner, 2026-12-24)", () => {
  it("nobody is asked until our side is filled in, by the No SAS Business admin only", async () => {
    const b = await health();
    expect(await state(b)).toBeNull();
    expect((await b.req("POST", "/hipaa-agreement/sign", signing())).statusCode).toBe(409);
    expect((await platform("GET", undefined, b.cookie)).statusCode).toBe(403);
    expect((await platform("PUT", { us: US }, b.cookie)).statusCode).toBe(403);
    expect((await platform("PUT", { us: { ...US, address: "" } })).statusCode).toBe(400);
    const saved = await platform("PUT", { us: US });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().us).toEqual(US);
    expect(saved.json().waiting.map((w: { id: string }) => w.id)).toContain(b.id);
    expect((await db.query("SELECT hipaa_agreement_enc AS e FROM platform_settings")).rows[0].e).not.toContain("Fake");
    expect(await state(b)).toBe("first");
  });

  it("every way in for a first client waits for the signature, then opens", async () => {
    const b = await health();
    const slug = `ha-${b.id.slice(0, 8)}`;
    await db.query("UPDATE businesses SET booking_enabled = true, booking_slug = $2, classes_online = true WHERE id = $1", [b.id, slug]);
    const add = await b.req("POST", "/clients", { name: "Jamie Fake" });
    expect(add.statusCode).toBe(409);
    expect(add.json()).toMatchObject({ error: "hipaa_agreement", message: expect.stringContaining("sign the HIPAA agreement") });
    expect((await b.req("POST", "/clients/import", { clients: [{ name: "Jamie Fake" }] })).json().error).toBe("hipaa_agreement");
    expect((await b.req("POST", "/appointments/import-named", { items: [{ clientName: "Jamie Fake", staffUserId: b.ownerId, date: "2027-01-05", startMinute: 600, durationMinutes: 60 }] })).json().error).toBe("hipaa_agreement");
    for (const url of [`/api/book/${slug}`, `/api/classes/${slug}`]) {
      const page = await app.inject({ method: "GET", url });
      expect(page.statusCode).toBe(404);
      expect(page.body).not.toContain("HIPAA");
    }

    const front = await b.member("admin");
    expect((await b.req("GET", "/hipaa-agreement")).json()).toMatchObject({ need: "first", canSign: true, us: US, signed: null });
    expect((await b.req("POST", "/hipaa-agreement/sign", signing(), front.cookie)).statusCode).toBe(403);
    expect((await b.req("POST", "/hipaa-agreement/sign", signing({ agreed: false }))).statusCode).toBe(400);
    expect((await b.req("POST", "/hipaa-agreement/sign", signing({ name: "" }))).statusCode).toBe(400);
    expect((await b.req("POST", "/hipaa-agreement/sign", signing({ version: "old" }))).json().error).toBe("changed");

    const signed = await b.req("POST", "/hipaa-agreement/sign", signing());
    expect(signed.statusCode, signed.body).toBe(201);
    expect(signed.json()).toMatchObject({ emailed: false, signed: { customer: "Fake Clinic LLC", name: "Test Owner", title: "Owner", us: US } });
    expect(signed.json().signed.doc.intro).toContain("Fake Clinic LLC");
    expect(await state(b)).toBe("signed");
    expect((await b.req("POST", "/hipaa-agreement/sign", signing())).json().error).toBe("nothing_to_sign");
    expect((await b.req("POST", "/clients", { name: "Jamie Fake" })).statusCode).toBe(201);
    expect((await app.inject({ method: "GET", url: `/api/book/${slug}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/classes/${slug}` })).statusCode).toBe(200);

    // Logged with ids only; stored encrypted; the admin sees who signed.
    const log = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'hipaa_agreement.sign'", [b.id])).rows;
    expect(log).toEqual([{ metadata: { version: "2026-12-24" } }]);
    expect((await db.query("SELECT signed_enc FROM hipaa_agreements WHERE business_id = $1", [b.id])).rows[0].signed_enc).not.toContain("Fake");
    expect((await platform("GET")).json().signed.find((s: { customer: string }) => s.customer === "Fake Clinic LLC")).toMatchObject({ name: "Test Owner" });
  });

  it("a business with clients already is asked now and keeps working, even read-only it can sign", async () => {
    await platform("PUT", { us: null });
    const b = await health();
    await b.client();
    await platform("PUT", { us: US });
    expect(await state(b)).toBe("now");
    expect((await b.req("POST", "/clients", { name: "Another Fake" })).statusCode).toBe(201);
    await db.query("UPDATE businesses SET trial_ends_at = now() - interval '40 days' WHERE id = $1", [b.id]);
    expect((await b.req("POST", "/clients", { name: "Third Fake" })).statusCode).toBe(402);
    expect((await b.req("POST", "/hipaa-agreement/sign", signing())).statusCode).toBe(201);
    // What was signed stays as signed when our details change later.
    await platform("PUT", { us: { ...US, company: "New Fake Name" } });
    expect((await b.req("GET", "/hipaa-agreement")).json()).toMatchObject({ need: null, us: null, doc: null, signed: { us: US } });
    await platform("PUT", { us: US });
  });

  it("isn't asked where HIPAA doesn't apply, or of No SAS Business's own", async () => {
    const salon = await newBusiness(app, db, { templateId: "salon" });
    expect(await state(salon)).toBeNull();
    expect((await salon.req("POST", "/clients", { name: "Jamie Fake" })).statusCode).toBe(201);
    expect(await state(admin)).toBeNull();
    // Another business of the same owner: nobody signs with themselves.
    const second = await health();
    expect(await state(second)).toBe("first");
    await db.query("UPDATE memberships SET user_id = $2 WHERE business_id = $1", [second.id, admin.ownerId]);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${second.id}`, headers: { cookie: admin.cookie } })).json().agreement).toBeNull();
  });

  it("a signature can't be changed or deleted, and outlives a deleted business", async () => {
    const b = await health();
    await b.req("POST", "/hipaa-agreement/sign", signing());
    await expect(db.query("UPDATE hipaa_agreements SET version = 'x' WHERE business_id = $1", [b.id])).rejects.toThrow(/never changed/);
    await expect(db.query("DELETE FROM hipaa_agreements WHERE business_id = $1", [b.id])).rejects.toThrow(/never changed/);
    // A new data key re-encrypts it.
    const enc = (await db.query("SELECT signed_enc FROM hipaa_agreements WHERE business_id = $1", [b.id])).rows[0].signed_enc;
    await db.query("UPDATE hipaa_agreements SET signed_enc = $2 WHERE business_id = $1", [b.id, crypto.encrypt(crypto.decrypt(enc))]);
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [b.id]);
    await deleteBusiness(db, b.id);
    expect((await db.query("SELECT 1 FROM businesses WHERE id = $1", [b.id])).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM hipaa_agreements WHERE business_id = $1", [b.id])).rowCount).toBe(1);
  });
});
