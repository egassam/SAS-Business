import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { sendDueReminders } from "../src/email.js";
import { H, newBusiness, setupApp, uniqueEmail } from "./helpers.js";

/** Job addresses (owner, 2026-12-24): several per client, on the visit and in the client's emails, asked when booking online. Fake data only. */
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
const inbox: Array<{ to: string; raw: string }> = [];
beforeAll(async () => {
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: "https://app.example.com" }));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw: raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=") });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const HOME = "12 Oak St, Manhattan, KS 66502";
const RENTAL = "88 Elm Ave, Manhattan, KS 66503";
const ip = () => `10.${randomBytes(3).join(".")}`;

async function cleaners(templateId = "services") {
  const t = await newBusiness(app, db, { name: "Bright Cleaning", templateId });
  await t.req("PUT", "/email/settings", { host: "127.0.0.1", port: (smtp.server.address() as AddressInfo).port, secure: false, user: "", password: "", fromName: "Bright Cleaning", fromAddress: `desk${uniqueEmail()}`, contactPhone: "(555) 010-0000", remindersEnabled: true, reminderHours: 24 });
  const service = (await t.req("POST", "/services", { name: "House cleaning", durationMinutes: 60 })).json().id as string;
  await t.req("PUT", `/staff/${t.ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
  expect((await t.req("PUT", "/booking/settings", { enabled: true, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [service], portalEnabled: true })).statusCode).toBe(200);
  const email = uniqueEmail();
  const jamie = await t.client("Jamie Rivera", { email });
  const add = async (body: object, clientId = jamie) => (await t.req("POST", `/clients/${clientId}/addresses`, body)).json();
  const list = async (clientId = jamie, cookie?: string) => (await t.req("GET", `/clients/${clientId}/addresses`, undefined, cookie)).json().addresses;
  const book = (over: object = {}) => t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: jamie, serviceId: service, date: day(5), startMinute: 600, durationMinutes: 60, allowOutsideHours: true, ...over });
  const visits = async (from = day(0), to = day(40), cookie?: string) => (await t.req("GET", `/appointments?from=${from}&to=${to}`, undefined, cookie)).json().visits;
  const online = (body: object, url = `/api/book/${t.slug}`) =>
    app.inject({ method: "POST", url, headers: { ...H, "x-forwarded-for": ip() }, payload: { agreePolicy: true, serviceId: service, date: day(6), startMinute: 600, name: "Nina New", email: uniqueEmail(), phone: "(555) 010-9999", ...body } });
  const mails = (to = email) => inbox.filter((m) => m.to === to).map((m) => m.raw);
  return { ...t, service, email, jamie, add, list, book, visits, online, mails };
}

describe("a client's addresses", () => {
  it("keeps several, with one main one, encrypted, and never in the activity log", async () => {
    const t = await cleaners();
    expect((await t.req("POST", `/clients/${t.jamie}/addresses`, { label: "Home", address: "12" })).json().message).toMatch(/street, city/);
    const home = await t.add({ label: "Home", address: HOME, accessNotes: "Gate code 4411" });
    const rental = await t.add({ label: "Rental", address: RENTAL });
    expect(await t.list()).toMatchObject([{ id: home.id, label: "Home", address: HOME, main: true, accessNotes: "Gate code 4411", notesHidden: false }, { id: rental.id, main: false }]);
    await t.req("PUT", `/clients/${t.jamie}/addresses/${rental.id}`, { label: "Rental house", address: RENTAL, main: true });
    expect(await t.list()).toMatchObject([{ id: rental.id, label: "Rental house", main: true }, { id: home.id, main: false, accessNotes: "Gate code 4411" }]);
    // Taking off the main one makes the other the main one.
    await t.req("DELETE", `/clients/${t.jamie}/addresses/${rental.id}`);
    expect(await t.list()).toMatchObject([{ id: home.id, main: true }]);
    expect((await t.req("PUT", `/clients/${t.jamie}/addresses/${rental.id}`, { label: "Back", address: RENTAL })).statusCode).toBe(404);
    const stored = JSON.stringify((await db.query("SELECT * FROM client_addresses WHERE client_id = $1", [t.jamie])).rows);
    expect(stored).not.toMatch(/Oak|Elm|4411|Home/);
    const log = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1", [t.id])).rows;
    expect(log.map((e) => e.action)).toEqual(expect.arrayContaining(["client.addresses_view", "client.address_add", "client.address_update", "client.address_remove"]));
    expect(JSON.stringify(log)).not.toMatch(/Oak|Elm|4411|Jamie/);
  });

  it("is for clients they can see, and only where the part is on", async () => {
    const t = await cleaners();
    const other = await cleaners();
    expect((await other.req("GET", `/clients/${t.jamie}/addresses`)).statusCode).toBe(404);
    const staff = await t.member("staff");
    expect((await t.req("GET", `/clients/${t.jamie}/addresses`, undefined, staff.cookie)).statusCode).toBe(404);
    const salon = await cleaners("salon");
    expect((await salon.req("GET", "")).json().menuOff).toContain("job_addresses");
    expect((await salon.req("GET", `/clients/${salon.jamie}/addresses`)).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/book/${salon.slug}` })).json().askAddress).toBe(false);
    expect((await salon.online({})).statusCode).toBe(201);
  });

  it("shows access notes only to the owner and the staff on that job", async () => {
    const t = await cleaners();
    const home = await t.add({ label: "Home", address: HOME, accessNotes: "Dog in the yard" });
    const [on, off] = [await t.member("staff"), await t.member("staff")];
    await db.query("UPDATE clients SET share_all = true WHERE id = $1", [t.jamie]);
    expect((await t.book({ staffUserId: on.userId })).statusCode).toBe(201);
    expect(await t.list(t.jamie, on.cookie)).toMatchObject([{ accessNotes: "Dog in the yard", notesHidden: false }]);
    expect(await t.list(t.jamie, off.cookie)).toMatchObject([{ accessNotes: "", notesHidden: true }]);
    expect((await t.visits(day(5), day(5), on.cookie))[0]).toMatchObject({ address: { id: home.id, label: "Home", address: HOME }, accessNotes: "Dog in the yard" });
    expect((await t.visits(day(5), day(5), off.cookie))[0]).toMatchObject({ address: { label: "Home" }, accessNotes: null });
    expect((await t.visits(day(5), day(5)))[0].accessNotes).toBe("Dog in the yard");
    // Someone who can't read them changes the address: the notes stay.
    await t.req("PUT", `/clients/${t.jamie}/addresses/${home.id}`, { label: "Home", address: RENTAL }, off.cookie);
    expect(await t.list()).toMatchObject([{ address: RENTAL, accessNotes: "Dog in the yard" }]);
  });
});

describe("the address on a visit", () => {
  it("is the main one unless another is chosen, stays when moved, and is in the emails without the access notes", async () => {
    const t = await cleaners();
    const home = await t.add({ label: "Home", address: HOME, accessNotes: "Gate code 4411" });
    const rental = await t.add({ label: "Rental", address: RENTAL });
    const r = (await t.book()).json();
    expect(r.clientEmail.emailed).toBe(true);
    expect(t.mails()[0]).toContain(`Where: ${HOME}`);
    expect(t.mails()[0]).not.toMatch(/4411|Gate/);
    expect(Buffer.from(/filename=appointment\.ics[\s\S]*?\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/.exec(t.mails()[0]!)?.[1] ?? "", "base64").toString().replace(/\r?\n /g, "")).toContain("LOCATION:12 Oak St");
    expect((await t.visits())[0].address.id).toBe(home.id);

    expect((await t.req("PUT", `/appointments/${r.id}/address`, { addressId: rental.id })).statusCode).toBe(200);
    const moved = (await t.req("POST", `/appointments/${r.id}/move`, { date: day(5), newDate: day(7), newStartMinute: 660, allowOutsideHours: true })).json();
    expect(t.mails()[1]).toContain(`Where: ${RENTAL}`);
    expect((await t.visits())[0]).toMatchObject({ appointmentId: moved.id, address: { id: rental.id } });
    // Taken off the client's list, it still shows on the visit.
    await t.req("DELETE", `/clients/${t.jamie}/addresses/${rental.id}`);
    expect((await t.visits())[0].address.address).toBe(RENTAL);
    // Cancelled: the email doesn't need it.
    await t.req("POST", `/appointments/${moved.id}/cancel`, { date: day(7) });
    expect(t.mails()[2]).not.toContain("Where:");

    // No address, by choice; and never another client's.
    const none = (await t.book({ date: day(8), addressId: null })).json();
    expect((await t.visits(day(8), day(8)))[0].address).toBeNull();
    expect(t.mails()[3]).not.toContain("Where:");
    const sam = await t.client("Sam Ortiz");
    const theirs = await t.add({ label: "Home", address: "5 Pine Rd, Manhattan, KS" }, sam);
    expect((await t.book({ date: day(9), addressId: theirs.id })).statusCode).toBe(400);
    expect((await t.req("PUT", `/appointments/${none.id}/address`, { addressId: theirs.id })).statusCode).toBe(400);
  });

  it("stays with a changed series, and the reminder says where", async () => {
    const t = await cleaners();
    const home = await t.add({ label: "Home", address: HOME, accessNotes: "Key under the mat" });
    const weekday = new Date(`${day(1)}T00:00:00Z`).getUTCDay();
    const r = (await t.book({ date: day(1), startMinute: 5, recurrence: { freq: "weekly", interval: 1, weekdays: [weekday], end: { type: "never" } } })).json();
    const next = (await t.req("POST", `/appointments/${r.id}/change-from`, { fromDate: day(8), startMinute: 660, durationMinutes: 90, allowOutsideHours: true })).json();
    expect((await t.visits(day(8), day(8)))[0]).toMatchObject({ appointmentId: next.id, address: { id: home.id } });
    inbox.length = 0;
    expect(await sendDueReminders(db, crypto, Date.now(), { businessId: t.id })).toMatchObject({ sent: 1, failed: 0 });
    expect(t.mails()[0]).toContain(`Where: ${HOME}`);
    expect(t.mails()[0]).not.toContain("Key under");
  });

  it("goes on an invoice and its email and PDF, kept as it was sent", async () => {
    const t = await cleaners();
    const line = { description: "House cleaning", quantityHundredths: 100, unitCents: 12000 };
    const body = { clientId: t.jamie, invoiceDate: day(0), termsDays: 15, workAddress: RENTAL, lines: [line] };
    const id = (await t.req("POST", "/invoices", body)).json().id;
    expect((await t.req("GET", `/invoices/${id}`)).json().workAddress).toBe(RENTAL);
    expect((await t.req("POST", `/invoices/${id}/send`, { how: "email", to: t.email })).statusCode).toBe(200);
    expect(t.mails().at(-1)).toContain(`Where the work is done: ${RENTAL}`);
    expect((await t.req("GET", `/invoices/${id}/pdf`)).statusCode).toBe(200);
    const copy = (await t.req("POST", `/invoices/${id}/copy`)).json().id;
    expect((await t.req("GET", `/invoices/${copy}`)).json().workAddress).toBe(RENTAL);
    // Changed by a screen that doesn't send it: it stays. Emptied: gone.
    const { workAddress: _w, ...without } = body;
    await t.req("PUT", `/invoices/${copy}`, without);
    expect((await t.req("GET", `/invoices/${copy}`)).json().workAddress).toBe(RENTAL);
    await t.req("PUT", `/invoices/${copy}`, { ...body, workAddress: "" });
    expect((await t.req("GET", `/invoices/${copy}`)).json().workAddress).toBe("");
    expect(JSON.stringify((await db.query("SELECT work_address_enc FROM invoices WHERE id = $1", [id])).rows)).not.toContain("Elm");
  });

  it("moves with a merged client, keeping one main address", async () => {
    const t = await cleaners();
    await t.add({ label: "Home", address: HOME });
    const dup = await t.client("Jamie R");
    await t.add({ label: "Home", address: RENTAL }, dup);
    expect((await t.req("POST", `/clients/${t.jamie}/merge`, { duplicateId: dup })).statusCode).toBe(200);
    expect(await t.list()).toMatchObject([{ address: HOME, main: true }, { address: RENTAL, main: false }]);
  });
});

describe("booking online", () => {
  it("asks for the address, saves it on the client, and emails it back", async () => {
    const t = await cleaners();
    expect((await app.inject({ url: `/api/book/${t.slug}` })).json().askAddress).toBe(true);
    const missing = await t.online({});
    expect(missing.statusCode).toBe(400);
    expect(missing.json().message).toMatch(/Enter the address/);
    expect((await db.query("SELECT 1 FROM appointments WHERE business_id = $1", [t.id])).rowCount).toBe(0);
    const email = uniqueEmail();
    const ok = await t.online({ email, address: HOME });
    expect(ok.json()).toMatchObject({ status: "booked", emailed: true, jobAddress: HOME });
    expect(t.mails(email)[0]).toContain(`Where: ${HOME}`);
    const v = (await t.visits())[0];
    expect(v.address).toMatchObject({ label: "From online booking", address: HOME });
    // Booked again, typed a little differently: the same address, not a second one.
    expect((await t.online({ email, address: "12 oak st\nmanhattan KS 66502", startMinute: 720 })).statusCode).toBe(201);
    expect(await t.list(v.clientId)).toHaveLength(1);
    // The client moves it from the email link: it's still there.
    const token = /\/visit#([A-Za-z0-9_-]+)/.exec(t.mails(email)[0]!)![1];
    expect((await app.inject({ method: "POST", url: "/api/visit/move", headers: { ...H, "x-forwarded-for": ip() }, payload: { token, date: day(9), startMinute: 600 } })).statusCode).toBe(200);
    expect(t.mails(email).at(-1)).toContain(`Where: ${HOME}`);
    expect((await t.visits(day(9), day(9)))[0].address.address).toBe(HOME);
  });

  it("lets a signed-in client pick one of theirs, never the access notes or someone else's", async () => {
    const t = await cleaners();
    const home = await t.add({ label: "Home", address: HOME, accessNotes: "Gate code 4411" });
    const portal = await t.portal(t.email);
    const details = await portal("GET", "/booking-details");
    expect(details.json().clients[0].addresses).toEqual([{ id: home.id, label: "Home", address: HOME }]);
    expect(details.body).not.toContain("4411");
    const body = { clientId: t.jamie, agreePolicy: true, serviceId: t.service, date: day(6), startMinute: 600, name: "Jamie Rivera", email: t.email, phone: "(555) 010-0101" };
    const theirs = await t.add({ label: "Home", address: RENTAL }, await t.client("Sam Ortiz"));
    expect((await portal("POST", "/book", { ...body, addressId: theirs.id })).statusCode).toBe(400);
    expect((await portal("POST", "/book", { ...body, addressId: home.id })).json()).toMatchObject({ status: "booked", jobAddress: HOME });
    expect((await portal("GET", "/me")).json().upcoming[0].address).toBe(HOME);
  });

  it("asks on the waitlist's opening too, unless it's already on their record", async () => {
    const t = await cleaners();
    await t.req("PUT", "/waitlist/settings", { enabled: true, cutoffHours: 2 });
    const visit = (await t.book({ date: day(6), startMinute: 540, durationMinutes: 480 })).json();
    const waiting = uniqueEmail();
    const join = await app.inject({ method: "POST", url: `/api/book/${t.slug}/waitlist`, headers: { ...H, "x-forwarded-for": ip() }, payload: { serviceId: t.service, fromDate: day(6), toDate: day(6), times: [], name: "Wanda Waiting", email: waiting, phone: "(555) 010-2222" } });
    expect(join.statusCode).toBeLessThan(300);
    await t.req("POST", `/appointments/${visit.id}/cancel`, { date: day(6), emailClient: false });
    const token = /\/waitlist#([A-Za-z0-9_-]+)/.exec(t.mails(waiting).at(-1)!)![1];
    const offer = (url: string, body: object = {}) => app.inject({ method: "POST", url: `/api/waitlist-offer/${url}`, headers: { ...H, "x-forwarded-for": ip() }, payload: { token, ...body } });
    expect((await offer("open")).json()).toMatchObject({ askAddress: true, addressOnFile: false });
    expect((await offer("book", { agreePolicy: true })).statusCode).toBe(400);
    expect((await offer("book", { agreePolicy: true, address: HOME })).json()).toMatchObject({ ok: true, emailed: true, calendar: { address: HOME } });
    expect(t.mails(waiting).at(-1)).toContain(`Where: ${HOME}`);
  });
});
