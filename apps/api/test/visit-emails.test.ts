import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { visitEmailNote } from "../src/visit-emails.js";
import { H, setupApp, signUp } from "./helpers.js";

/**
 * The client is emailed when the business books, moves or cancels a visit in the app (owner, 2026-12-21: a client
 * booked in the app got no email; "This is a big mistake that could cost business so make sure it never happens
 * again"). On unless unchecked; the answer always says whether it went. Fake data only.
 */

let app: FastifyInstance;
let db: Db;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db } = await setupApp());
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "t" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw: raw.replace(/=\r?\n/g, "") });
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

const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const longDay = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

async function setup(withMail = true) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  if (withMail) {
    await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "desk@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  }
  const email = `client${Math.random().toString(36).slice(2, 8)}@example.com`;
  const client = (await req("POST", "/clients", { name: "Jamie Rivera", email })).json().id as string;
  const mine = () => inbox.filter((m) => m.to === email);
  const service = (await req("POST", "/services", { name: "Deep tissue massage", durationMinutes: 60 })).json().id as string;
  const book = (date: string, extra: object = {}) =>
    req("POST", "/appointments", { staffUserId: ownerId, clientId: client, serviceId: service, date, startMinute: 600, durationMinutes: 60, allowOutsideHours: true, ...extra });
  return { req, client, mine, book, businessId, ownerId, service };
}

describe("emails to the client when the business changes a visit", () => {
  it("books: a confirmation by default, with the date, time, change link and calendar file, never the service", async () => {
    const t = await setup();
    const day = ahead(5);
    const r = await t.book(day);
    expect(r.statusCode).toBe(201);
    expect(r.json().clientEmail).toEqual({ emailed: true, to: "client" });
    expect(t.mine()).toHaveLength(1);
    const raw = t.mine()[0]!.raw;
    expect(raw).toContain(`Your appointment is booked for ${longDay(day)}`);
    expect(raw).toContain("10:00 AM");
    expect(raw).toContain("Hi Jamie");
    expect(raw).toMatch(/Content-Type: text\/calendar/i);
    expect(raw).not.toMatch(/Deep tissue|massage/i);
    const log = (await t.req("GET", "/email/log")).json().emails;
    expect(log.filter((e: { kind: string; status: string }) => e.kind === "confirmation" && e.status === "sent")).toHaveLength(1);
  });

  it("unchecked, a past date, no email on file, or email not set up: not sent, and the answer says why", async () => {
    const t = await setup();
    expect((await t.book(ahead(6), { emailClient: false })).json().clientEmail).toEqual({ emailed: false, reason: "unchecked" });
    expect((await t.book(ahead(-3))).json().clientEmail).toEqual({ emailed: false, reason: "past" });
    expect(t.mine()).toHaveLength(0);
    const noEmail = (await t.req("POST", "/clients", { name: "Morgan Lee" })).json().id;
    expect((await t.book(ahead(7), { clientId: noEmail })).json().clientEmail).toEqual({ emailed: false, reason: "no_email" });
    const u = await setup(false);
    expect((await u.book(ahead(5))).json().clientEmail).toEqual({ emailed: false, reason: "email_not_set_up" });
    expect(visitEmailNote({ emailed: false, reason: "no_email" })).toContain("no email address on their page");
    expect(visitEmailNote({ emailed: true, to: "client" })).toBe("The client was emailed.");
  });

  it("a repeating series: the confirmation is for its first visit (a skipped first date moves it on)", async () => {
    const t = await setup();
    const start = ahead(3);
    const weekday = new Date(`${start}T00:00:00Z`).getUTCDay();
    const r = await t.book(start, { recurrence: { freq: "weekly", interval: 1, weekdays: [weekday], end: { type: "never" } }, skipDates: [start] });
    expect(r.json().clientEmail.emailed).toBe(true);
    expect(t.mine().at(-1)!.raw).toContain(`booked for ${longDay(ahead(10))}`);
  });

  it("moves and cancels: the client hears of each unless unchecked", async () => {
    const t = await setup();
    const day = ahead(5);
    const id = (await t.book(day, { emailClient: false })).json().id;
    const moved = await t.req("POST", `/appointments/${id}/move`, { date: day, newDate: ahead(8), newStartMinute: 660, allowOutsideHours: true });
    expect(moved.json().clientEmail).toEqual({ emailed: true, to: "client" });
    expect(t.mine().at(-1)!.raw).toContain(`Your appointment is now on ${longDay(ahead(8))}`);
    expect(t.mine().at(-1)!.raw).toContain("11:00 AM");
    const newId = moved.json().id;
    const cancelled = await t.req("POST", `/appointments/${newId}/cancel`, { date: ahead(8) });
    expect(cancelled.json().clientEmail).toEqual({ emailed: true, to: "client" });
    expect(t.mine().at(-1)!.raw).toContain(`Your appointment on ${longDay(ahead(8))} is cancelled`);
    expect(t.mine()).toHaveLength(2);
    // Unchecked: nothing.
    const other = (await t.book(ahead(9), { emailClient: false })).json().id;
    expect((await t.req("POST", `/appointments/${other}/cancel`, { date: ahead(9), emailClient: false })).json().clientEmail).toEqual({ emailed: false, reason: "unchecked" });
    expect(t.mine()).toHaveLength(2);
  });

  it("a longer service: the email says the new length, never the service; the same length isn't mentioned", async () => {
    const t = await setup();
    const day = ahead(5);
    const long = (await t.req("POST", "/services", { name: "Hot stone massage", durationMinutes: 90 })).json().id;
    const id = (await t.book(day, { emailClient: false })).json().id;
    const r = await t.req("POST", `/appointments/${id}/move`, { date: day, newDate: ahead(6), newStartMinute: 660, serviceId: long, durationMinutes: 90, allowOutsideHours: true });
    expect(r.json().clientEmail).toEqual({ emailed: true, to: "client" });
    const raw = t.mine().at(-1)!.raw;
    expect(raw).toContain(`now on ${longDay(ahead(6))}`);
    expect(raw).toContain("Your visit is now 90 minutes.");
    expect(raw).not.toMatch(/hot stone|massage/i);
    await t.req("POST", `/appointments/${r.json().id}/move`, { date: ahead(6), newDate: ahead(7), newStartMinute: 660, allowOutsideHours: true });
    expect(t.mine()).toHaveLength(2);
    expect(t.mine().at(-1)!.raw).not.toContain("Your visit is now");
    // A series from a date on.
    const start = ahead(9);
    const series = (await t.book(start, { recurrence: { freq: "weekly", interval: 1, weekdays: [new Date(`${start}T00:00:00Z`).getUTCDay()], end: { type: "never" } }, emailClient: false })).json().id;
    await t.req("POST", `/appointments/${series}/change-from`, { fromDate: ahead(16), startMinute: 600, durationMinutes: 90, serviceId: long, allowOutsideHours: true });
    expect(t.mine().at(-1)!.raw).toContain("Your visit is now 90 minutes.");
  });

  it("a series changed from a date, or cancelled whole: the client is told of the next visit", async () => {
    const t = await setup();
    const start = ahead(2);
    const weekday = new Date(`${start}T00:00:00Z`).getUTCDay();
    const id = (await t.book(start, { recurrence: { freq: "weekly", interval: 1, weekdays: [weekday], end: { type: "never" } }, emailClient: false })).json().id;
    const changed = await t.req("POST", `/appointments/${id}/change-from`, { fromDate: ahead(9), startMinute: 840, durationMinutes: 60, allowOutsideHours: true });
    expect(changed.json().clientEmail).toEqual({ emailed: true, to: "client" });
    expect(t.mine().at(-1)!.raw).toContain(`now on ${longDay(ahead(9))}`);
    expect(t.mine().at(-1)!.raw).toContain("2:00 PM");
    const del = await t.req("DELETE", `/appointments/${changed.json().id}`);
    expect(del.json().clientEmail).toEqual({ emailed: true, to: "client" });
    expect(t.mine().at(-1)!.raw).toContain(`Your appointment on ${longDay(ahead(9))} is cancelled`);
  });
});
