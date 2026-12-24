import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { EMPTY_HEALTH_HISTORY } from "@sas/core";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { sendDueReminders } from "../src/email.js";
import { allPartsOn, H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth(_a, _s, cb) {
      cb(null, { user: "test" });
    },
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const WIFI = "http://192.168.1.20:8080";
let n = 0;

/** Email bodies are quoted-printable: undo soft line breaks so links can be found whole. */
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const linkIn = (raw: string) => /(https?:\/\/[^\s"<]+\/intake#[A-Za-z0-9_-]+)/.exec(body(raw))?.[1] ?? null;

async function setup(target: FastifyInstance = app) {
  const { cookie } = await signUp(target);
  const businessId = (await target.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  await allPartsOn(db, businessId);
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await target.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, extra: Record<string, string> = {}) =>
    target.inject({ method, url: `${base}${url}`, headers: { ...(method === "GET" ? { cookie } : { ...H, cookie }), ...extra }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 0, endMinute: 1439 })) });
  const slug = `links-${++n}-${Date.now() % 100000}`;
  await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
  await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  const book = async (date: string, startMinute: number, who = { name: "Jamie Rivera", email: "jamie@example.com", phone: "(555) 010-1234" }, headers: Record<string, string> = {}) => {
    const res = await target.inject({ method: "POST", url: `/api/book/${slug}`, headers: { ...H, ...headers }, payload: { agreePolicy: true, serviceId: svc, date, startMinute, ...who } });
    expect(res.statusCode, res.body).toBe(201);
    return res;
  };
  return { cookie, businessId, base, ownerId, req, svc, book };
}

describe("the forms link in booking confirmations and reminders", () => {
  it("is left out until an address clients can open is known; then confirmations carry it", async () => {
    const t = await setup();
    // Staff have only used the app on this computer (localhost): no address yet.
    expect((await t.req("GET", "/intake/settings")).json()).toMatchObject({ linkInEmails: true, linkAddress: null });
    let before = inbox.length;
    expect((await t.book(plusDays(utcToday(), 5), 600)).statusCode).toBe(201);
    expect(inbox.length).toBe(before + 2); // the confirmation, after the business's notice
    expect(linkIn(inbox.at(-1)!.raw)).toBeNull();
    expect(body(inbox.at(-1)!.raw)).toContain("Your appointment is booked");

    // The owner opens the app from an address clients can reach: it is learned.
    await t.req("GET", "/intake/settings", undefined, { origin: WIFI });
    expect((await t.req("GET", "/intake/settings")).json().linkAddress).toBe(WIFI);

    // A new booking (a different client) gets the link; its page opens with both forms.
    before = inbox.length;
    const visit = plusDays(utcToday(), 20);
    expect((await t.book(visit, 600, { name: "Alex Kim", email: "alex@example.com", phone: "(555) 010-2222" })).statusCode).toBe(201);
    const mail = inbox.at(-1)!;
    expect(inbox.length).toBe(before + 2); // the confirmation, after the business's notice
    const link = linkIn(mail.raw)!;
    expect(link.startsWith(`${WIFI}/intake#`)).toBe(true);
    expect(body(mail.raw)).toContain("Before your visit, please fill in your forms");
    expect(body(mail.raw)).not.toMatch(/health history|consent/i);
    const opened = await app.inject({ method: "POST", url: "/api/intake/open", headers: H, payload: { token: link.split("#")[1] } });
    expect(opened.json().kinds).toEqual(["health_history", "consent"]);
    // It works at least until two days after the visit (the visit is 20 days away; links last 7 days).
    const req = (await db.query("SELECT expires_at, source, created_by FROM intake_requests WHERE business_id = $1 AND source = 'booking'", [t.businessId])).rows[0];
    expect(new Date(req.expires_at).getTime()).toBeGreaterThanOrEqual(Date.parse(`${plusDays(visit, 2)}T00:00:00Z`) - 86_400_000);
    expect(req.created_by).toBeNull();
  });

  it("the booked screen shows the forms link only to a client this booking added", async () => {
    const t = await setup();
    await t.req("GET", "/intake/settings", undefined, { origin: WIFI });
    const first = (await t.book(plusDays(utcToday(), 5), 600)).json();
    expect(first.formsLink.startsWith(`${WIFI}/intake#`)).toBe(true);
    expect(first.formsLink).toBe(linkIn(inbox.at(-1)!.raw));
    // The same person again (already on file): the email may carry it, the screen never does.
    expect((await t.book(plusDays(utcToday(), 6), 600)).json().formsLink).toBeNull();
    // Someone typing a known phone with a new email: never.
    expect((await t.book(plusDays(utcToday(), 7), 600, { name: "Jamie Rivera", email: "other@example.com", phone: "(555) 010-1234" })).json().formsLink).toBeNull();
  });

  it("a public page cannot change the address that goes into emails", async () => {
    const t = await setup();
    await t.req("GET", "/intake/settings", undefined, { origin: WIFI });
    await t.book(plusDays(utcToday(), 6), 600, undefined, { origin: "https://evil.example", host: "evil.example" });
    expect(linkIn(inbox.at(-1)!.raw)!.startsWith(`${WIFI}/intake#`)).toBe(true);
    expect((await t.req("GET", "/intake/settings")).json().linkAddress).toBe(WIFI);
  });

  it("reminders carry a fresh link when forms are still needed; the older automatic link stops working", async () => {
    const t = await setup();
    await t.req("GET", "/intake/settings", undefined, { origin: WIFI });
    // Reminders on for this business only while this test runs. The visit is 25 days out, so other
    // test files sending reminders for "now" never see it.
    const mailSettings = { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", reminderHours: 24 };
    await t.req("PUT", "/email/settings", { ...mailSettings, remindersEnabled: true });
    const visitDay = plusDays(utcToday(), 25);
    await t.book(visitDay, 720);
    const first = linkIn(inbox.at(-1)!.raw)!;
    // A link staff made by hand keeps working.
    const clientId = (await t.req("GET", "/clients")).json().clients[0].id;
    const staffLink = (await t.req("POST", `/clients/${clientId}/intake/requests`, { kinds: ["consent"], mode: "link" })).json().token;

    const before = inbox.length;
    const r = await sendDueReminders(db, crypto, Date.parse(`${visitDay}T00:30:00Z`), { businessId: t.businessId });
    await t.req("PUT", "/email/settings", { ...mailSettings, remindersEnabled: false });
    expect(r.sent).toBeGreaterThanOrEqual(1);
    const reminder = inbox.slice(before).find((m) => m.to === "jamie@example.com")!;
    expect(body(reminder.raw)).toContain("This is a reminder");
    expect(body(reminder.raw)).toContain("Cancellation policy: Please give more than 24 hours' notice");
    const second = linkIn(reminder.raw)!;
    expect(second).not.toBe(first);
    const open = (token: string) => app.inject({ method: "POST", url: "/api/intake/open", headers: H, payload: { token } });
    expect((await open(first.split("#")[1]!)).statusCode).toBe(404);
    expect((await open(second.split("#")[1]!)).statusCode).toBe(200);
    expect((await open(staffLink)).statusCode).toBe(200);
  });

  it("no link once the forms are signed, or when the business turns it off", async () => {
    const t = await setup();
    await t.req("GET", "/intake/settings", undefined, { origin: WIFI });
    await t.book(plusDays(utcToday(), 8), 600);
    const token = linkIn(inbox.at(-1)!.raw)!.split("#")[1];
    const signed = await app.inject({
      method: "POST", url: "/api/intake/submit", headers: H,
      payload: {
        token,
        healthHistory: { ...EMPTY_HEALTH_HISTORY, dateOfBirth: "1985-04-12", emergencyName: "Sam", emergencyPhone: "555-010-0199", hadMassageBefore: false },
        consent: { agreed: true, privacyNoticeReceived: false },
        signature: { name: "Jamie Rivera", signer: "client", relationship: "" },
      },
    });
    expect(signed.statusCode).toBe(200);
    await t.book(plusDays(utcToday(), 9), 600);
    expect(linkIn(inbox.at(-1)!.raw)).toBeNull();

    const s = (await t.req("GET", "/intake/settings")).json();
    await t.req("PUT", "/intake/settings", { consentText: s.consentText, privacyNotice: false, linkDays: 7, linkInEmails: false });
    await t.book(plusDays(utcToday(), 10), 600, { name: "Alex Kim", email: "alex@example.com", phone: "(555) 010-2222" });
    expect(linkIn(inbox.at(-1)!.raw)).toBeNull();
  });

  it("the hosted address (PUBLIC_URL) is used, and nothing is learned from requests", async () => {
    const hosted = await setupApp({ PUBLIC_URL: "https://app.example.com" });
    try {
      const t = await setup(hosted.app);
      await t.req("GET", "/intake/settings", undefined, { origin: WIFI });
      expect((await t.req("GET", "/intake/settings")).json().linkAddress).toBe("https://app.example.com");
      await t.book(plusDays(utcToday(), 4), 600);
      expect(linkIn(inbox.at(-1)!.raw)!.startsWith("https://app.example.com/intake#")).toBe(true);
      expect((await hosted.db.query("SELECT public_base_url FROM businesses WHERE id = $1", [t.businessId])).rows[0].public_base_url).toBeNull();
    } finally {
      await hosted.app.close();
      await hosted.db.end();
    }
  });
});

describe("addresses clients can open", () => {
  it("never uses this computer's or a private network address for client links", async () => {
    const { clientReachableOrigin } = await import("../src/intake-links.js");
    expect(clientReachableOrigin("http://192.168.1.20:8080/x")).toBe("http://192.168.1.20:8080");
    expect(clientReachableOrigin("https://app.example.com")).toBe("https://app.example.com");
    for (const v of ["http://localhost:8080", "http://127.0.0.1:8080", "https://sas-laptop.tail1234.ts.net", "http://100.101.102.103:8080", "http://100.64.0.1"]) {
      expect(clientReachableOrigin(v)).toBeNull();
    }
    expect(clientReachableOrigin("http://100.20.1.1")).toBe("http://100.20.1.1"); // an ordinary address, not Tailscale's range
  });
});
