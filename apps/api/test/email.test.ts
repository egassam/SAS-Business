import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { acceptsReplies, appointmentEmail, sendDueReminders, withAddress, type MailSettings } from "../src/email.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
  // A local test mail server that keeps what it receives.
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth(_auth, _session, cb) {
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
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(resolve));
  await app.close();
  await db.end();
});


async function setup(tz = "America/Chicago") {
  const { cookie, email } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: tz } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const settings = {
    host: "127.0.0.1", port, secure: false, user: "owner@example.com", password: "app-password",
    fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: true, reminderHours: 24,
  };
  return { cookie, email, businessId, base, ownerId, req, settings };
}

describe("email settings", () => {
  it("saves the account, never returns the password, and sends a test email", async () => {
    const t = await setup();
    expect((await t.req("PUT", "/email/settings", t.settings)).statusCode).toBe(200);
    const read = (await t.req("GET", "/email/settings")).json();
    expect(read).toMatchObject({ host: "127.0.0.1", hasPassword: true, remindersEnabled: true });
    expect(JSON.stringify(read)).not.toContain("app-password");
    const raw = JSON.stringify((await db.query("SELECT smtp_pass_enc FROM businesses WHERE id = $1", [t.businessId])).rows);
    expect(raw).not.toContain("app-password");
    const before = inbox.length;
    expect((await t.req("POST", "/email/test", { to: "owner@example.com" })).statusCode).toBe(200);
    expect(inbox.length).toBe(before + 1);
    expect(inbox.at(-1)!.raw).toContain("No SAS Business test email");
  });

  it("keeps whether replies are read; a send-only address leaves it as it was until changed", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", t.settings);
    expect((await t.req("GET", "/email/settings")).json().repliesRead).toBe(true);
    await t.req("PUT", "/email/settings", { ...t.settings, repliesRead: false });
    expect((await t.req("GET", "/email/settings")).json().repliesRead).toBe(false);
    await t.req("PUT", "/email/settings", t.settings); // left out: kept
    expect((await t.req("GET", "/email/settings")).json().repliesRead).toBe(false);
  });

  it("explains when the email server cannot be reached", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", { ...t.settings, port: 1, remindersEnabled: false });
    const res = await t.req("POST", "/email/test", { to: "owner@example.com" });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Couldn't reach the email server/);
  });

  it("will not turn reminders on without an account", async () => {
    const t = await setup();
    const res = await t.req("PUT", "/email/settings", { ...t.settings, host: "", fromAddress: "" });
    expect(res.statusCode).toBe(400);
  });
});

describe("reminders", () => {
  it("emails each upcoming visit once, including visits from a never-ending series, with no health details", async () => {
    const t = await setup("UTC");
    await t.req("PUT", "/email/settings", t.settings);
    const client = (await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).json().id;
    const noEmail = (await t.req("POST", "/clients", { name: "Morgan Lee" })).json().id;
    const optedOut = (await t.req("POST", "/clients", { name: "Avery Stone", email: "avery@example.com" })).json().id;
    await t.req("PUT", `/clients/${optedOut}/reminders`, { enabled: false });
    // A weekly series on Tuesdays at 10:00 UTC that started long ago, plus others.
    const service = (await t.req("POST", "/services", { name: "Deep tissue massage", durationMinutes: 60 })).json().id;
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, serviceId: service, date: "2020-01-07", startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } }, allowOutsideHours: true });
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: noEmail, date: "2026-12-08", startMinute: 600, durationMinutes: 60 });
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: optedOut, date: "2026-12-08", startMinute: 720, durationMinutes: 60 });

    const before = inbox.length;
    // Monday 2026-12-07 at 12:00 UTC: Tuesday 10:00 is 22 hours away.
    const now = Date.UTC(2026, 11, 7, 12, 0);
    expect(await sendDueReminders(db, crypto, now, { businessId: t.businessId })).toEqual({ sent: 1, failed: 0 });
    const mail = inbox.at(-1)!;
    expect(mail.to).toBe("jamie@example.com");
    expect(mail.raw).toContain("Tuesday, December 8, 2026 at 10:00 AM");
    expect(mail.raw).toContain("Hi Jamie");
    expect(mail.raw).toContain("(555) 010-0000");
    expect(mail.raw).not.toMatch(/Deep tissue|massage service|notes/i);
    // It carries a calendar file for the visit: the time and the business, never the service.
    expect(mail.raw).toMatch(/Content-Type: text\/calendar/i);
    expect(mail.raw).toContain("appointment.ics");
    // Running again does not send it twice.
    expect(await sendDueReminders(db, crypto, now + 60_000, { businessId: t.businessId })).toEqual({ sent: 0, failed: 0 });
    expect(inbox.length).toBe(before + 1);
    // Too early for the next week's visit; a week later it goes out.
    expect(await sendDueReminders(db, crypto, now - 3 * 3_600_000, { businessId: t.businessId })).toEqual({ sent: 0, failed: 0 });
    expect(await sendDueReminders(db, crypto, now + 7 * 86_400_000, { businessId: t.businessId })).toEqual({ sent: 1, failed: 0 });
    const log = (await t.req("GET", "/email/log")).json().emails;
    expect(log.filter((e: { kind: string; status: string }) => e.kind === "reminder" && e.status === "sent")).toHaveLength(2);
  });

  it("sends one reminder for a client with two visits the same day, naming both, with a calendar file for each (review idea 5)", async () => {
    const t = await setup("UTC");
    await t.req("PUT", "/email/settings", t.settings);
    const client = (await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie.two@example.com" })).json().id;
    // The later one is booked first: the email still leads with the earlier.
    for (const startMinute of [840, 600]) {
      const r = await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, date: "2026-12-08", startMinute, durationMinutes: 60, allowOutsideHours: true });
      expect(r.statusCode, r.body).toBe(201);
    }
    const now = Date.UTC(2026, 11, 7, 12, 0);
    const mine = () => inbox.filter((m) => m.to === "jamie.two@example.com" && m.raw.includes("Reminder: your appointment"));
    expect(await sendDueReminders(db, crypto, now, { businessId: t.businessId })).toEqual({ sent: 1, failed: 0 });
    expect(mine()).toHaveLength(1);
    const raw = mine()[0]!.raw;
    expect(raw).toContain("10:00 AM");
    expect(raw).toContain("2:00 PM");
    expect(raw.indexOf("10:00 AM")).toBeLessThan(raw.indexOf("2:00 PM"));
    expect(raw.match(/Content-Type: text\/calendar/gi)).toHaveLength(2);
    // Both visits count as reminded: nothing more goes out later.
    expect(await sendDueReminders(db, crypto, now + 5 * 3_600_000, { businessId: t.businessId })).toEqual({ sent: 0, failed: 0 });
    expect((await db.query("SELECT 1 FROM email_log WHERE client_id = $1 AND kind = 'reminder' AND status = 'sent'", [client])).rowCount).toBe(2);
  });

  it("ends every client email with the business's name and address (owner, 2026-12-21)", async () => {
    const t = await setup("UTC");
    await t.req("PUT", "/email/settings", t.settings);
    await t.req("PUT", "/page", { enabled: false, slug: `addr-${Date.now()}`, tagline: "", about: "", address: "923 Westport Place, Suite 210\nManhattan, KS 66502", phone: "", email: "", website: "", instagram: "", facebook: "", tiktok: "", reviewUrl: "", hoursText: "", showPrices: true, serviceIds: [] });
    const client = (await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie.addr@example.com" })).json().id;
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, date: "2026-12-08", startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    expect(await sendDueReminders(db, crypto, Date.UTC(2026, 11, 7, 12, 0), { businessId: t.businessId })).toEqual({ sent: 1, failed: 0 });
    const raw = inbox.at(-1)!.raw.replace(/=\r?\n/g, "");
    expect(raw).toContain("923 Westport Place, Suite 210");
    expect(raw).toContain("Manhattan, KS 66502");
  });

  it("adds the address once, and leaves an email alone when there's no address", () => {
    const s = { fromName: "BCS Wellness", address: "923 Westport Place, Suite 210\nManhattan, KS 66502" } as MailSettings;
    const out = withAddress(s, "Hi.", "<html><body><p>Hi.</p></body></html>");
    expect(out.text).toBe("Hi.\n\nBCS Wellness\n923 Westport Place, Suite 210\nManhattan, KS 66502");
    expect(out.html).toBe('<html><body><p>Hi.</p><p style="color:#4b5563;font-size:13px;line-height:1.5">BCS Wellness<br>923 Westport Place, Suite 210<br>Manhattan, KS 66502</p></body></html>');
    // A marketing email that already shows it: unchanged.
    const already = "News\n\nBCS Wellness\n923 Westport Place, Suite 210\nManhattan, KS 66502";
    expect(withAddress(s, already, "<p>News</p>").text).toBe(already);
    expect(withAddress({ fromName: "X" } as MailSettings, "Hi.", "<p>Hi.</p>")).toEqual({ text: "Hi.", html: "<p>Hi.</p>" });
  });

  it("does not remind cancelled visits and retries failures a few times", async () => {
    const t = await setup("UTC");
    await t.req("PUT", "/email/settings", { ...t.settings, port: 1 }); // a server that does not answer
    const client = (await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).json().id;
    const id = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, date: "2026-12-08", startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } } })).json().id;
    await t.req("POST", `/appointments/${id}/cancel`, { date: "2026-12-15" });
    const now = Date.UTC(2026, 11, 7, 12, 0);
    expect(await sendDueReminders(db, crypto, now, { businessId: t.businessId })).toEqual({ sent: 0, failed: 1 });
    expect(await sendDueReminders(db, crypto, now + 1, { businessId: t.businessId })).toEqual({ sent: 0, failed: 1 });
    expect(await sendDueReminders(db, crypto, now + 2, { businessId: t.businessId })).toEqual({ sent: 0, failed: 1 });
    expect(await sendDueReminders(db, crypto, now + 3, { businessId: t.businessId })).toEqual({ sent: 0, failed: 0 }); // gave up after 3 tries
    // The cancelled visit on the 15th is never reminded.
    await t.req("PUT", "/email/settings", t.settings);
    expect(await sendDueReminders(db, crypto, now + 7 * 86_400_000, { businessId: t.businessId })).toEqual({ sent: 0, failed: 0 });
  });
  it("one visit or business it can't read never stops the others' reminders", async () => {
    const broken = await setup("UTC");
    const good = await setup("UTC");
    const visit = async (t: Awaited<ReturnType<typeof setup>>, email: string) => {
      await t.req("PUT", "/email/settings", t.settings);
      const client = (await t.req("POST", "/clients", { name: "Sam Lee", email })).json().id;
      await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, date: "2027-03-02", startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
      return client;
    };
    const unreadable = await visit(broken, "broken@example.com");
    await visit(good, "good@example.com");
    // Damage the first client's stored name, as if saved under another key.
    const enc = (await db.query("SELECT name_enc FROM clients WHERE id = $1", [unreadable])).rows[0].name_enc as string;
    await db.query("UPDATE clients SET name_enc = $2 WHERE id = $1", [unreadable, enc.slice(0, -4) + (enc.endsWith("AAAA") ? "BBBB" : "AAAA")]);
    const before = inbox.length;
    const r = await sendDueReminders(db, crypto, Date.UTC(2027, 2, 1, 12, 0)); // other tests' weekly visits may also be due
    expect(r.failed).toBeGreaterThanOrEqual(1);
    const to = inbox.slice(before).map((m) => m.to);
    expect(to).toContain("good@example.com");
    expect(to).not.toContain("broken@example.com");
  });
});

describe("message wording", () => {
  it("names only the business, date and time", () => {
    const m = appointmentEmail("reminder", { clientName: "Rivera, Jamie", business: "Healing Hands", date: "2026-12-08", minute: 870, phone: null });
    expect(m.subject).toBe("Reminder: your appointment on Tuesday, December 8, 2026");
    expect(m.text).toContain("Hi Rivera");
    expect(m.text).toContain("at 2:30 PM");
    expect(m.html).not.toContain("<script");
  });

  it("adds the cancellation policy to emails about an upcoming visit, not to a cancellation", () => {
    const v = { clientName: "Jamie", business: "BCS Wellness", date: "2026-12-17", minute: 915, policy: ["Please give notice.", "A <b> fee."] };
    for (const kind of ["reminder", "confirmation", "moved"] as const) {
      const m = appointmentEmail(kind, v);
      expect(m.text).toContain("Cancellation policy: Please give notice. A <b> fee.");
      expect(m.html).toContain("A &lt;b&gt; fee.");
    }
    expect(appointmentEmail("cancelled", v).text).not.toContain("Cancellation policy");
  });

  it("tells the client about a credit card surcharge on the booking confirmation", () => {
    const surcharge = "Starting January 7, 2027, a 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash.";
    const v = { clientName: "Jamie", business: "BCS Wellness", date: "2026-12-17", minute: 915, surcharge };
    expect(appointmentEmail("confirmation", v).text).toContain(`Paying by card: ${surcharge}`);
    expect(appointmentEmail("confirmation", v).html).toContain("<strong>Paying by card:</strong> Starting January 7, 2027");
    expect(appointmentEmail("confirmation", { ...v, surcharge: null }).text).not.toContain("Paying by card");
  });

  it("asks for a reply only when replies reach the business", () => {
    expect(acceptsReplies({ fromAddress: "no-reply@nosasbusiness.com" })).toBe(false);
    expect(acceptsReplies({ fromAddress: "NoReply@example.com" })).toBe(false);
    expect(acceptsReplies({ fromAddress: "bcswellnessmhk@gmail.com" })).toBe(true);
    expect(acceptsReplies({ fromAddress: "info@bcswellnessmhk.com", repliesRead: false })).toBe(false); // send-only address
    const v = { clientName: "Jamie", business: "BCS Wellness", date: "2026-12-17", minute: 915, changeLink: "https://app.example/visit#x" };
    const withPhone = appointmentEmail("confirmation", { ...v, phone: "785-341-2331", canReply: false });
    expect(withPhone.text).toContain("After that, please call 785-341-2331.");
    expect(withPhone.text + withPhone.html).not.toMatch(/reply to this email/);
    const noPhone = appointmentEmail("cancelled", { ...v, phone: null, canReply: false });
    expect(noPhone.text).toContain("To book again, please contact BCS Wellness.");
    const ownMailbox = appointmentEmail("confirmation", { ...v, phone: "785-341-2331", canReply: true });
    expect(ownMailbox.text).toContain("please call 785-341-2331 or reply to this email.");
    // A business that takes texts only (owner, 2026-12-08: "I only accept text").
    const texts = appointmentEmail("confirmation", { ...v, phone: "785-341-2331", phoneVia: "text", canReply: false });
    expect(texts.text).toContain("After that, please text 785-341-2331.");
    expect(texts.text + texts.html).not.toMatch(/call/i);
    expect(appointmentEmail("cancelled", { ...v, phone: "785-341-2331", phoneVia: "both", canReply: true }).text).toContain("please call or text 785-341-2331 or reply to this email.");
  });
});
