import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { deleteBusiness } from "../src/closing.js";
import { sendDueReminders } from "../src/email.js";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, newBusiness, setupApp, uniqueEmail } from "./helpers.js";

/** Tutoring and music lessons (owner, 2026-12-24): parents with students, attendance, notes and make-ups. Fake data only. */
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
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

/** A tutor's business: a parent, Dana, with a student, Mia, who has lessons. */
async function tutoring() {
  const t = await newBusiness(app, db, { templateId: "lessons", kindId: "music_lessons" });
  const email = uniqueEmail();
  const dana = await t.client("Dana Rivera", { email, phone: "555-010-0101" });
  const mia = (await t.req("POST", `/clients/${dana}/students`, { name: "Mia Rivera" })).json().id as string;
  const svc = (await t.req("POST", "/services", { name: "Piano lesson", durationMinutes: 30, priceCents: 4000 })).json().id as string;
  const book = async (clientId: string, date: string, startMinute = 600, extra: object = {}, cookie?: string) => {
    const r = await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, serviceId: svc, date, startMinute, durationMinutes: 30, allowOutsideHours: true, ...extra }, cookie);
    if (r.statusCode !== 201) throw new Error(r.body);
    return r.json() as { id: string; clientEmail: object };
  };
  const mark = (appointmentId: string, date: string, attendance: string | null, missedChoice?: string, cookie?: string) => t.req("POST", "/lessons/attendance", { appointmentId, date, attendance, ...(missedChoice ? { missedChoice } : {}) }, cookie);
  const visit = async (id: string, date: string, cookie?: string) => (await t.req("GET", `/appointments?from=${date}&to=${date}`, undefined, cookie)).json().visits.find((v: { appointmentId: string }) => v.appointmentId === id);
  const mail = () => t.req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Fake Music", fromAddress: "desk@example.com", contactPhone: "(555) 010-0000", remindersEnabled: true, reminderHours: 48 });
  return { ...t, email, dana, mia, svc, book, mark, visit, mail };
}

describe("a parent with students", () => {
  it("the student uses the parent's contact, whichever screen changes it", async () => {
    const t = await tutoring();
    const of = async (id: string) => (await t.req("GET", `/clients/${id}`)).json();
    expect(await of(t.mia)).toMatchObject({ name: "Mia Rivera", email: t.email, phone: "555-010-0101", marketingEmails: false });
    expect((await t.req("GET", `/clients/${t.dana}/family`)).json()).toEqual({ parent: null, students: [{ id: t.mia, name: "Mia Rivera" }] });
    expect((await t.req("GET", `/clients/${t.mia}/family`)).json()).toEqual({ parent: { id: t.dana, name: "Dana Rivera", open: true }, students: [] });
    const next = uniqueEmail();
    expect((await t.req("PUT", `/clients/${t.dana}`, { name: "Dana Rivera", phone: "555-010-0202", email: next })).statusCode).toBe(200);
    expect(await of(t.mia)).toMatchObject({ email: next, phone: "555-010-0202" });
    // From a student's side: the whole family's contact, brothers and sisters too.
    const leo = (await t.req("POST", `/clients/${t.dana}/students`, { name: "Leo Rivera" })).json().id as string;
    expect((await t.req("PUT", `/clients/${t.mia}`, { name: "Mia R.", phone: "555-010-0303", email: next })).statusCode).toBe(200);
    expect(await of(t.dana)).toMatchObject({ name: "Dana Rivera", phone: "555-010-0303" });
    expect(await of(leo)).toMatchObject({ name: "Leo Rivera", phone: "555-010-0303" });
    expect((await t.req("GET", "/clients")).json().clients.find((c: { id: string }) => c.id === leo)).toMatchObject({ parentName: "Dana Rivera" });
    // The parent signs in once and sees everyone, themselves first.
    const portal = await t.portal(next);
    expect((await portal("GET", "/booking-details")).json().clients.map((c: { name: string; student: boolean }) => [c.name, c.student])).toEqual([["Dana Rivera", false], ["Mia R.", true], ["Leo Rivera", true]]);
    expect(await t.audits("client.family_view")).toHaveLength(2);
  });

  it("links people already on the list, one level deep, and an adult student can go on their own", async () => {
    const t = await tutoring();
    const sam = await t.client("Sam Lee", { phone: "555-010-0404" });
    expect((await t.req("POST", `/clients/${t.dana}/students`, { studentId: sam })).statusCode).toBe(201);
    expect((await t.req("GET", `/clients/${sam}`)).json()).toMatchObject({ email: t.email, phone: "555-010-0101" });
    expect((await t.req("POST", `/clients/${t.mia}/students`, { name: "Nested" })).json()).toMatchObject({ error: "already_family" });
    const alex = await t.client("Alex Kim");
    expect((await t.req("POST", `/clients/${alex}/students`, { studentId: t.dana })).statusCode).toBe(409);
    expect((await t.req("POST", `/clients/${alex}/students`, { studentId: sam })).statusCode).toBe(409);
    expect((await t.req("POST", `/clients/${alex}/students`, { studentId: alex })).statusCode).toBe(409);
    expect((await t.req("DELETE", `/clients/${sam}/parent`)).json()).toEqual({ parent: null, students: [] });
    expect((await t.req("PUT", `/clients/${t.dana}`, { name: "Dana Rivera", phone: "555-010-0909", email: t.email })).statusCode).toBe(200);
    expect((await t.req("GET", `/clients/${sam}`)).json().phone).toBe("555-010-0101");
    // A student added on their own first gets a parent, who takes over their phone and email.
    expect((await t.req("POST", `/clients/${sam}/parent`, { name: "Robin Lee", phone: "555-010-0505" })).json().parent).toMatchObject({ name: "Robin Lee", open: true });
    expect((await t.req("GET", `/clients/${sam}`)).json()).toMatchObject({ phone: "555-010-0505", email: t.email });
    // Another business's people can't be linked, and someone who can't see the client gets nothing.
    const other = await tutoring();
    expect((await t.req("POST", `/clients/${t.dana}/students`, { studentId: other.mia })).statusCode).toBe(404);
    const teacher = await t.member("staff");
    expect((await t.req("GET", `/clients/${t.mia}/family`, undefined, teacher.cookie)).statusCode).toBe(404);
  });

  it("merging keeps the family together", async () => {
    const t = await tutoring();
    const twin = await t.client("Dana R");
    const leo = (await t.req("POST", `/clients/${twin}/students`, { name: "Leo Rivera" })).json().id as string;
    expect((await t.req("POST", `/clients/${t.dana}/merge`, { duplicateId: twin })).statusCode).toBe(200);
    expect((await t.req("GET", `/clients/${t.dana}/family`)).json().students.map((s: { id: string }) => s.id)).toEqual([t.mia, leo]);
    expect((await t.req("GET", `/clients/${leo}`)).json().email).toBe(t.email);
    const mia2 = await t.client("Mia");
    expect((await t.req("POST", `/clients/${mia2}/merge`, { duplicateId: t.mia })).statusCode).toBe(200);
    expect((await t.req("GET", `/clients/${mia2}/family`)).json().parent).toMatchObject({ id: t.dana });
  });

  it("emails about a student's lesson greet the parent and say whose it is, never the service", async () => {
    const t = await tutoring();
    expect((await t.mail()).statusCode).toBe(200);
    const a = await t.book(t.mia, day(1));
    expect(a.clientEmail).toEqual({ emailed: true, to: "client" });
    const mine = () => inbox.filter((m) => m.to === t.email).map((m) => m.raw);
    expect(mine()[0]).toContain("Hi Dana,");
    expect(mine()[0]).toContain("Mia's appointment with Fake Studio");
    expect(mine()[0]).not.toMatch(/piano/i);
    await sendDueReminders(db, crypto, Date.now(), { businessId: t.id });
    expect(mine()[1]).toContain("This is a reminder of Mia's appointment with");
    await t.req("POST", `/appointments/${a.id}/cancel`, { date: day(1) });
    expect(mine()[2]).toContain("Mia's appointment with Fake Studio is cancelled");
  });
});

describe("lessons", () => {
  it("services that look like lessons are lessons where the part is on", async () => {
    const t = await tutoring();
    const list = async (b = t) => (await b.req("GET", "/services")).json().services as Array<{ name: string; lesson: boolean }>;
    expect((await list()).find((s) => s.name === "Piano lesson")!.lesson).toBe(true);
    await t.req("POST", "/services", { name: "Recital fee", durationMinutes: 60 });
    expect((await list()).find((s) => s.name === "Recital fee")!.lesson).toBe(false);
    const salon = await newBusiness(app, db, { templateId: "salon" });
    await salon.req("POST", "/services", { name: "Makeup lesson", durationMinutes: 60 });
    const names = async () => ((await salon.req("GET", "/services")).json().services as Array<{ name: string; lesson: boolean }>).filter((s) => s.lesson).map((s) => s.name);
    expect(await names()).toEqual([]);
    const b = (await salon.req("GET", "")).json();
    await salon.req("PUT", "/modules", { modules: b.modules, menuOff: b.menuOff.filter((x: string) => x !== "lessons") });
    expect(await names()).toEqual(["Makeup lesson"]);
  });

  it("attendance: came, late, and missed with charge, no charge or a make-up", async () => {
    const t = await tutoring();
    const a = await t.book(t.mia, day(-3));
    expect((await t.mark(a.id, day(-3), "missed")).statusCode).toBe(400);
    expect((await t.mark(a.id, day(-2), "came")).statusCode).toBe(404);
    const soon = await t.book(t.mia, day(2));
    expect((await t.mark(soon.id, day(2), "came")).json()).toMatchObject({ message: "Attendance is marked on the day of the lesson or later." });
    expect((await t.mark(a.id, day(-3), "late")).json().lesson).toMatchObject({ attendance: "late", missedChoice: null, clientName: "Mia Rivera" });
    expect((await t.mark(a.id, day(-3), "missed", "charge")).json().feeCents).toBe(4000);
    expect(await t.visit(a.id, day(-3))).toMatchObject({ lesson: true, noShow: true, noShowFee: { feeCents: 4000 }, lessonMark: { attendance: "missed", missedChoice: "charge" }, formsNeeded: false });
    expect((await t.mark(a.id, day(-3), "missed", "free")).json().feeCents).toBe(0);
    expect((await t.visit(a.id, day(-3))).noShowFee).toBeNull();
    expect((await t.mark(a.id, day(-3), "missed", "makeup")).json().lesson.makeupsOwed).toMatchObject([{ date: day(-3) }]);
    expect((await t.mark(a.id, day(-3), "came")).json().lesson.makeupsOwed).toEqual([]);
    expect((await t.visit(a.id, day(-3))).noShow).toBe(false);
    expect((await t.mark(a.id, day(-3), null)).json().lesson.attendance).toBeNull();
    // Already paid: charging a missed lesson adds nothing.
    const sale = await t.req("POST", "/sales", { appointmentId: a.id, visitDate: day(-3), clientId: t.mia, lines: [{ kind: "service", name: "Fake piano lesson", unitCents: 4000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 4000 }] });
    expect(sale.statusCode, sale.body).toBe(201);
    expect((await t.mark(a.id, day(-3), "missed", "charge")).json().feeCents).toBe(0);
    for (const e of await t.audits("lesson.attendance")) expect(JSON.stringify(e.metadata)).not.toMatch(/Mia|piano/i);
  });

  it("a make-up lesson: owed, booked, moved, cancelled, and free only when the missed one was paid", async () => {
    const t = await tutoring();
    const missed = await t.book(t.mia, day(-10));
    await t.mark(missed.id, day(-10), "missed", "makeup");
    const up = await t.book(t.mia, day(3), 660);
    const makeup = (id: string, date: string, on = true) => t.req("POST", "/lessons/makeup", { appointmentId: id, date, on });
    expect((await makeup(up.id, day(3))).json()).toMatchObject({ makeup: { date: day(-10), paid: false }, makeupsOwed: [] });
    expect((await t.visit(up.id, day(3))).makeup).toEqual({ date: day(-10), paid: false });
    const moved = (await t.req("POST", `/appointments/${up.id}/move`, { date: day(3), newDate: day(4), newStartMinute: 660, allowOutsideHours: true })).json().id as string;
    expect((await t.visit(moved, day(4))).makeup).toMatchObject({ date: day(-10) });
    await t.req("POST", `/appointments/${moved}/cancel`, { date: day(4) });
    const students = async () => (await t.req("GET", "/lessons")).json().students;
    expect(await students()).toMatchObject([{ id: t.mia, name: "Mia Rivera", parentName: "Dana Rivera", makeupsOwed: 1, last: { date: day(-10), attendance: "missed", missedChoice: "makeup" } }]);
    // A repeating lesson can't be a make-up; with none owed there's nothing to make up.
    const weekly = await t.book(t.mia, day(1), 900, { recurrence: { freq: "weekly", interval: 1, weekdays: [new Date(`${day(1)}T00:00:00Z`).getUTCDay()], end: { type: "never" } } });
    expect((await makeup(weekly.id, day(1))).statusCode).toBe(400);
    const again = await t.book(t.mia, day(5));
    await makeup(again.id, day(5));
    expect((await makeup((await t.book(t.mia, day(6))).id, day(6))).json()).toMatchObject({ error: "none_owed" });
    await makeup(again.id, day(5), false);
    // Given without a visit: by hand, and back.
    const id = (await t.req("GET", `/clients/${t.mia}/lessons`)).json().makeupsOwed[0].id as string;
    expect((await t.req("POST", `/lessons/${id}/made-up`, { madeUp: true })).json()).toEqual({ makeupsOwed: [] });
    expect((await t.req("POST", `/lessons/${id}/made-up`, { madeUp: false })).json().makeupsOwed).toHaveLength(1);
  });

  it("monthly billing: a make-up for a billed lesson isn't billed again, and a charged missed lesson is", async () => {
    const t = await tutoring();
    const [a, b, c] = [await t.book(t.mia, day(-20)), await t.book(t.mia, day(-15)), await t.book(t.mia, day(-8))];
    await t.req("PUT", `/clients/${t.mia}/monthly-billing`, { on: true, since: day(-40) });
    await t.mark(b.id, day(-15), "missed", "charge");
    const first = await t.req("POST", `/clients/${t.mia}/monthly-billing/invoice`);
    expect(first.statusCode).toBeLessThan(300);
    const lines = async (id: string) => (await t.req("GET", `/invoices/${id}`)).json().lines.map((l: { description: string; unitCents: number }) => [l.description, l.unitCents]);
    expect(await lines(first.json().id)).toEqual([["Piano lesson", 4000], ["Missed lesson", 4000], ["Piano lesson", 4000]]);
    // Missed after all, though billed: the make-up is free and never on the next invoice.
    await t.mark(a.id, day(-20), "missed", "makeup");
    const up = await t.book(t.mia, day(-1), 700);
    expect((await t.req("POST", "/lessons/makeup", { appointmentId: up.id, date: day(-1), on: true })).json().makeup).toEqual({ date: day(-20), paid: true });
    expect((await t.visit(up.id, day(-1))).billing).toBeNull();
    expect((await t.req("GET", `/clients/${t.mia}/monthly-billing`)).json().waitingVisits).toBe(0);
    expect(c.id).toBeTruthy();
  });

  it("notes: encrypted, only for the student's own teachers and the owner; the front desk marks attendance", async () => {
    const t = await tutoring();
    const [teacher, colleague, desk] = [await t.member("staff"), await t.member("staff"), await t.member("front_desk")];
    // The teacher's own student: the owner sees the notes though the student isn't theirs.
    const kai = (await t.req("POST", "/clients", { name: "Kai Brown", email: uniqueEmail() }, teacher.cookie)).json().id as string;
    const a = await t.book(kai, day(-1), 600, { staffUserId: teacher.userId }, teacher.cookie);
    const at = { appointmentId: a.id, date: day(-1) };
    const note = { ...at, covered: "C major scale", practice: "Ten minutes a day", privateNote: "Ask about the recital", share: true };
    expect((await t.req("PUT", "/lessons/note", note, teacher.cookie)).json()).toMatchObject({ note: { covered: "C major scale" }, shared: true, hasNote: true });
    const stored = (await db.query("SELECT content_enc FROM lesson_visits WHERE client_id = $1", [kai])).rows[0].content_enc as string;
    expect(stored).not.toContain("scale");
    const url = `/lessons/${a.id}/${day(-1)}`;
    expect((await t.req("GET", url)).json().note).toMatchObject({ privateNote: "Ask about the recital" });
    expect((await t.req("GET", `/clients/${kai}/lessons`)).json()).toMatchObject({ name: "Kai Brown", notes: true, clientPage: false, lessons: [{ note: { practice: "Ten minutes a day" }, teacher: "Test" }] });
    expect((await t.req("GET", "/lessons")).json().students.map((s: { name: string }) => s.name)).toContain("Kai Brown");
    // The front desk: attendance yes, notes never.
    expect((await t.mark(a.id, day(-1), "came", undefined, desk.cookie)).statusCode).toBe(200);
    const seen = await t.req("GET", url, undefined, desk.cookie);
    expect(seen.json()).toMatchObject({ note: null, hasNote: false, last: null, attendance: "came" });
    expect(seen.body + (await t.req("GET", `/clients/${kai}/lessons`, undefined, desk.cookie)).body).not.toMatch(/scale|Ten minutes|recital/);
    expect((await t.req("PUT", "/lessons/note", note, desk.cookie)).statusCode).toBe(403);
    // A colleague who isn't their teacher: nothing. Shared with everyone in the business: the student, not the notes.
    expect((await t.req("GET", url, undefined, colleague.cookie)).statusCode).toBe(404);
    await db.query("UPDATE clients SET share_all = true WHERE id = $1", [kai]);
    expect((await t.req("GET", url, undefined, colleague.cookie)).json().note).toBeNull();
    expect((await t.req("PUT", "/lessons/note", note, colleague.cookie)).statusCode).toBe(403);
    const other = await tutoring();
    expect((await other.req("GET", url)).statusCode).toBe(404);
    expect((await t.audits("lesson.note_save")).map((e) => e.metadata)).toEqual([{ appointmentId: a.id, date: day(-1), shared: true }]);
    // The next lesson shows what they were asked to practice.
    const next = await t.book(kai, day(0), 1, { staffUserId: teacher.userId }, teacher.cookie);
    expect((await t.req("GET", `/lessons/${next.id}/${day(0)}`, undefined, teacher.cookie)).json().last).toEqual({ date: day(-1), covered: "C major scale", practice: "Ten minutes a day" });
  });

  it("the to-finish list has lessons not marked yet", async () => {
    const t = await tutoring();
    await db.query("UPDATE businesses SET notes_due_from = '2020-01-01' WHERE id = $1", [t.id]);
    const a = await t.book(t.mia, day(-1));
    const list = async () => (await t.req("GET", "/notes/to-finish")).json().visits;
    expect(await list()).toMatchObject([{ appointmentId: a.id, lesson: true, training: false, clientName: "Mia Rivera" }]);
    await t.mark(a.id, day(-1), "came");
    expect(await list()).toEqual([]);
  });

  it("the parent sees shared notes in the portal, never the private one or one not shared", async () => {
    const t = await tutoring();
    const portal = await t.portal(t.email);
    expect((await portal("GET", "/lessons")).json()).toEqual({ people: [] });
    const [a, b] = [await t.book(t.mia, day(-8)), await t.book(t.mia, day(-1))];
    await t.req("PUT", "/lessons/note", { appointmentId: a.id, date: day(-8), covered: "Scales", practice: "Page 4", privateNote: "SECRET", share: true });
    await t.req("PUT", "/lessons/note", { appointmentId: b.id, date: day(-1), covered: "HIDDEN", practice: "", privateNote: "", share: false });
    await t.mark(b.id, day(-1), "missed", "makeup");
    const r = await portal("GET", "/lessons");
    expect(r.json().people).toMatchObject([{ name: "Mia Rivera", makeupsOwed: 1, lessons: [{ date: day(-1), attendance: "missed", covered: "" }, { date: day(-8), covered: "Scales", practice: "Page 4" }] }]);
    expect(r.body).not.toMatch(/SECRET|HIDDEN/);
    expect(await t.audits("portal.lessons_view")).toHaveLength(1);
    await db.query("UPDATE businesses SET menu_off = array_append(menu_off, 'lessons') WHERE id = $1", [t.id]);
    expect((await portal("GET", "/lessons")).json()).toEqual({ people: [] });
  });

  it("a closed business's families and lessons are deleted with it", async () => {
    const t = await tutoring();
    const a = await t.book(t.mia, day(-1));
    await t.mark(a.id, day(-1), "missed", "makeup");
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [t.id]);
    await deleteBusiness(db, t.id);
    expect((await db.query("SELECT 1 FROM clients WHERE business_id = $1 UNION ALL SELECT 1 FROM lesson_visits WHERE business_id = $1", [t.id])).rowCount).toBe(0);
  });
});

describe("a parent books online for their child", () => {
  it("makes the parent and the student once, books the student, and emails the parent", async () => {
    const t = await tutoring();
    await t.mail();
    await t.req("PUT", `/staff/${t.ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 900 })) });
    await t.req("PUT", "/booking/settings", { enabled: true, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [t.svc] });
    const page = (await app.inject({ method: "GET", url: `/api/book/${t.slug}` })).json();
    expect(page.students).toBe(true);
    const email = uniqueEmail();
    const book = (startMinute: number, extra: object = {}) =>
      app.inject({ method: "POST", url: `/api/book/${t.slug}`, headers: H, payload: { serviceId: t.svc, date: day(4), startMinute, agreePolicy: true, name: "Robin Lee", email, phone: "555-010-0606", studentName: "Sam Lee", ...extra } });
    expect((await book(540)).json()).toMatchObject({ status: "booked", emailed: true });
    expect((await book(600, { studentName: " sam  lee " })).json()).toMatchObject({ status: "booked" });
    expect((await book(660, { studentName: "Robin Lee" })).json()).toMatchObject({ status: "booked" });
    const people = (await t.req("GET", "/clients")).json().clients.filter((c: { name: string }) => / Lee$/.test(c.name));
    expect(people.map((c: { name: string; parentName?: string }) => [c.name, c.parentName])).toEqual([["Robin Lee", undefined], ["Sam Lee", "Robin Lee"]]);
    const mine = inbox.filter((m) => m.to === email).map((m) => m.raw);
    expect(mine[0]).toContain("Hi Robin,");
    expect(mine[0]).toContain("Sam's appointment with Fake Studio");
    expect(mine[2]).toContain("Your appointment with Fake Studio");
    // Signed in: a new child goes under the parent, and the student picked is the one booked.
    const portal = await t.portal(email);
    const who = (await portal("GET", "/booking-details")).json().clients as Array<{ id: string; name: string }>;
    const own = (startMinute: number, extra: object) => portal("POST", "/book", { serviceId: t.svc, date: day(5), startMinute, agreePolicy: true, name: "Robin Lee", email, phone: "555-010-0606", ...extra });
    expect((await own(540, { clientId: who[0]!.id, studentName: "Ana Lee" })).json()).toMatchObject({ status: "booked" });
    expect((await own(600, { clientId: who.find((w) => w.name === "Sam Lee")!.id })).json()).toMatchObject({ status: "booked" });
    const after = inbox.filter((m) => m.to === email).map((m) => m.raw);
    expect(after[3]).toContain("Ana's appointment");
    expect(after[4]).toContain("Hi Robin,");
    expect(after[4]).toContain("Sam's appointment");
    expect((await portal("GET", "/booking-details")).json().clients).toHaveLength(3);
  });
});
