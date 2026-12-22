import { afterAll, beforeAll, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { EMPTY_HEALTH_HISTORY } from "@sas/core";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { fillBirthdaysFromForms } from "../src/form-birthdays.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers: H, payload });

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const client = async (name: string) => (await req("POST", "/clients", { name, email: `${name.split(" ")[0]!.toLowerCase()}@example.com` })).json().id as string;
  const token = async (clientId: string) => (await req("POST", `/clients/${clientId}/intake/requests`, { kinds: ["health_history"], mode: "link" })).json().token as string;
  const fill = async (clientId: string, dateOfBirth: string) => {
    const r = await post("/api/intake/submit", {
      token: await token(clientId),
      healthHistory: { ...EMPTY_HEALTH_HISTORY, dateOfBirth, emergencyName: "Sam", emergencyPhone: "555-010-0199", hadMassageBefore: false },
      signature: { name: "Fake Person", signer: "client", relationship: "" },
    });
    expect(r.statusCode, r.body).toBe(200);
  };
  const birthday = async (clientId: string) => (await req("GET", `/clients/${clientId}`)).json().birthday as string;
  return { businessId, req, client, token, fill, birthday };
}

it("the intake form's date of birth becomes the client's birthday, month and day only, and replaces a different one", async () => {
  const t = await setup();
  const id = await t.client("Jamie Rivera");
  expect(await t.birthday(id)).toBe("");
  await t.fill(id, "1985-04-12");
  expect(await t.birthday(id)).toBe("04-12");
  const stored = (await db.query("SELECT birthday_enc FROM clients WHERE id = $1", [id])).rows[0].birthday_enc as string;
  expect(stored).not.toContain("04-12");
  expect((await t.req("PUT", `/clients/${id}/details`, { birthday: "5/1", referredById: null })).statusCode).toBe(200);
  await t.fill(id, "1985-04-12");
  expect(await t.birthday(id)).toBe("04-12");
  // The same again changes nothing, so nothing more is logged.
  await t.fill(id, "1985-04-12");
  const log = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'client.update' AND metadata->>'from' = 'intake_form'", [t.businessId])).rows;
  expect(log).toHaveLength(2);
  expect(JSON.stringify(log)).not.toMatch(/04-12|1985/);
});

it("the form mentions the birthday email only when this client would get it", async () => {
  const t = await setup();
  const id = await t.client("Jamie Rivera");
  const says = async () => (await post("/api/intake/open", { token: await t.token(id) })).json().birthdayEmail as boolean;
  expect(await says()).toBe(false);
  await db.query("UPDATE businesses SET smtp_host = 'mail.example.com', marketing_address_enc = $2 WHERE id = $1", [t.businessId, crypto.encrypt("1 Main St")]);
  await db.query("INSERT INTO auto_emails (business_id, kind, enabled, days, subject_enc, body_enc) VALUES ($1,'birthday',true,0,$2,$2)", [t.businessId, crypto.encrypt("Hi")]);
  expect(await says()).toBe(true);
  await db.query("UPDATE clients SET marketing_emails = false WHERE id = $1", [id]);
  expect(await says()).toBe(false);
});

it("forms already on file fill in empty birthdays, once for each business", async () => {
  const t = await setup();
  const [empty, own, none] = [await t.client("Jamie Rivera"), await t.client("Morgan Lee"), await t.client("Alex Fake")];
  await t.fill(empty, "1980-01-05");
  await t.fill(empty, "1980-02-29");
  await t.fill(own, "1990-07-04");
  // As it was before: no birthday from the form, and one typed by hand.
  await db.query("UPDATE clients SET birthday_enc = NULL WHERE id = $1", [empty]);
  await t.req("PUT", `/clients/${own}/details`, { birthday: "8/9", referredById: null });
  await db.query("UPDATE businesses SET form_birthdays_at = NULL WHERE id = $1", [t.businessId]);
  expect(await fillBirthdaysFromForms(db, crypto, 100)).toMatchObject({ filled: 1 });
  expect([await t.birthday(empty), await t.birthday(own), await t.birthday(none)]).toEqual(["02-29", "08-09", ""]);
  // Not again: a birthday taken off afterwards stays off.
  await t.req("PUT", `/clients/${empty}/details`, { birthday: "", referredById: null });
  expect(await fillBirthdaysFromForms(db, crypto, 100)).toEqual({ businesses: 0, filled: 0 });
  expect(await t.birthday(empty)).toBe("");
});
