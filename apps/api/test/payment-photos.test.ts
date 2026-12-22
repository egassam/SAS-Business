import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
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

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("FAKE CHECK 5521 account 000111222"), randomBytes(200)]);
const PDF = Buffer.from("%PDF-1.4 not a picture, a document");
const picture = { dataBase64: JPG.toString("base64") };
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id as string;
  const req = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).json().id as string;
  const actions = async () => (await db.query("SELECT action, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'payment.photo%' ORDER BY seq", [businessId])).rows as Array<{ action: string; m: string }>;
  return { businessId, req, member, clientId, actions };
}

it("invoice payments: a picture is encrypted, opened only by people who can open the invoice, and stays out of the client's copy", async () => {
  const { req, member, clientId, actions } = await setup();
  const other = await setup();
  const line = { serviceDate: today(), description: "Chair massage", quantityHundredths: 100, unitCents: 10000, taxable: false };
  const made = await req("POST", "/invoices", { clientId, invoiceDate: today(), termsDays: 30, lines: [line] });
  expect(made.statusCode, made.body).toBe(201);
  const id = made.json().id as string;
  expect((await req("POST", `/invoices/${id}/send`, { how: "mark" })).statusCode).toBe(200);
  const paid = (await req("POST", `/invoices/${id}/payments`, { paidDate: today(), amountCents: 4000, method: "check", reference: "5521" })).json().id as string;
  const url = `/invoices/${id}/payments/${paid}/photos`;

  // Only pictures.
  expect((await req("POST", url, { dataBase64: PDF.toString("base64") })).json().error).toBe("invalid_file");
  const added = await req("POST", url, picture);
  expect(added.statusCode, added.body).toBe(201);
  const photo = added.json().id as string;
  expect((await req("GET", `/invoices/${id}`)).json().payments[0].photos).toEqual([{ id: photo, mime: "image/jpeg" }]);

  const stored = (await db.query("SELECT file_enc FROM payment_photos WHERE id = $1", [photo])).rows[0].file_enc as Buffer;
  expect(stored.includes(Buffer.from("5521"))).toBe(false);
  const seen = await req("GET", `${url}/${photo}`);
  expect(seen.headers["content-type"]).toBe("image/jpeg");
  expect(seen.headers["cache-control"]).toBe("no-store");
  expect(seen.rawPayload.equals(JPG)).toBe(true);

  // Someone in the business who isn't this client's provider, a bookkeeper, and another business: nothing.
  expect((await req("GET", `${url}/${photo}`, undefined, await member("admin"))).statusCode).toBe(404);
  expect((await req("GET", `${url}/${photo}`, undefined, await member("bookkeeper"))).statusCode).toBe(403);
  expect((await other.req("GET", `${url}/${photo}`)).statusCode).toBe(404);

  // Up to five, and none added to a removed payment; what's there stays for the record.
  for (let i = 0; i < 4; i++) expect((await req("POST", url, picture)).statusCode).toBe(201);
  expect((await req("POST", url, picture)).json().error).toBe("too_many");
  expect((await req("DELETE", `${url}/${photo}`)).statusCode).toBe(200);
  expect((await req("GET", `${url}/${photo}`)).statusCode).toBe(404);
  expect((await req("DELETE", `/invoices/${id}/payments/${paid}`)).statusCode).toBe(200);
  expect((await req("POST", url, picture)).json().error).toBe("payment_removed");
  expect((await req("GET", `/invoices/${id}`)).json().payments[0].photos).toHaveLength(4);

  const log = await actions();
  expect(log.map((l) => l.action)).toEqual(["payment.photo_add", "payment.photo_view", ...Array(4).fill("payment.photo_add"), "payment.photo_remove"]);
  expect(JSON.stringify(log)).not.toMatch(/Jamie|5521/);
});

it("sales: a picture on the receipt, hidden from people the client is hidden from", async () => {
  const { req, member, clientId } = await setup();
  const sold = await req("POST", "/sales", { clientId, lines: [{ kind: "custom", name: "Oil", unitCents: 2500, quantity: 1, taxable: false }], payments: [{ method: "check", amountCents: 2500, reference: "88" }] });
  expect(sold.statusCode, sold.body).toBe(201);
  const id = sold.json().id as string;
  const url = `/sales/${id}/photos`;
  expect((await req("GET", `/sales/${id}`)).json().photos).toEqual([]);
  const photo = (await req("POST", url, picture)).json().id as string;
  expect((await req("GET", `/sales/${id}`)).json().photos).toEqual([{ id: photo, mime: "image/jpeg" }]);
  expect((await req("GET", `${url}/${photo}`)).rawPayload.equals(JPG)).toBe(true);
  // The bookkeeper opens the receipt without the client's name, and isn't told there's a picture.
  const books = await member("bookkeeper");
  expect((await req("GET", `/sales/${id}`, undefined, books)).json()).toMatchObject({ clientName: null, photos: null });
  expect((await req("GET", `${url}/${photo}`, undefined, books)).statusCode).toBe(403);
  const admin = await member("admin");
  expect((await req("GET", `/sales/${id}`, undefined, admin)).json().photos).toBeNull();
  expect((await req("GET", `${url}/${photo}`, undefined, admin)).statusCode).toBe(404);
  expect((await req("DELETE", `${url}/${photo}`)).statusCode).toBe(200);
  expect((await req("GET", `/sales/${id}`)).json().photos).toEqual([]);
});
