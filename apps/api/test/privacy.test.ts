import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** A business with two providers: A (the owner, massage) and B (a chiropractor who joined). */
async function practice() {
  const a = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: a.cookie }, payload: { name: "Shared Space", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const b = await signUp(app);
  const id = async (cookie: string) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const aId = await id(a.cookie);
  const bId = await id(b.cookie);
  await db.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,'staff','chiropractic')", [businessId, bId]);
  const as = (cookie: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  return { businessId, A: as(a.cookie), B: as(b.cookie), aId, bId, aCookie: a.cookie, bCookie: b.cookie };
}

describe("each provider sees only their own clients", () => {
  it("another provider's client is invisible everywhere until the client agrees to share", async () => {
    const p = await practice();
    const x = (await p.A("POST", "/clients", { name: "Jamie Private", phone: "555-010-0001", email: "jamie@example.com" })).json().id;
    const day = plusDays(utcToday(), -1);
    const appt = (await p.A("POST", "/appointments", { staffUserId: p.aId, clientId: x, date: day, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().id;
    const sale = (await p.A("POST", "/sales", { clientId: x, lines: [{ kind: "custom", name: "Massage", unitCents: 9000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 9000 }] })).json().id;

    // B: not in the list; every detail answers "not found".
    expect((await p.B("GET", "/clients")).json().clients).toEqual([]);
    for (const url of [`/clients/${x}`, `/clients/${x}/contact`, `/clients/${x}/intake`, `/clients/${x}/packages`, `/clients/${x}/fees`, `/clients/${x}/sharing`]) {
      expect((await p.B("GET", url)).statusCode, url).toBe(404);
    }
    expect((await p.B("PUT", `/clients/${x}`, { name: "Changed", phone: "", email: "" })).statusCode).toBe(404);
    // The schedule shows A's visit to B as Busy: the time only.
    const v = (await p.B("GET", `/appointments?from=${day}&to=${day}`)).json().visits[0];
    expect(v).toMatchObject({ busy: true, clientId: "", clientName: "Busy", serviceName: null, summary: "", note: null, saleId: null });
    expect(JSON.stringify(v)).not.toContain("Jamie");
    // B cannot change, mark, check out or write notes for A's visit or client.
    expect((await p.B("POST", `/appointments/${appt}/cancel`, { date: day })).statusCode).toBe(404);
    expect((await p.B("POST", `/appointments/${appt}/no-show`, { date: day, noShow: true })).statusCode).toBe(404);
    expect((await p.B("POST", "/sales", { clientId: x, lines: [{ kind: "custom", name: "x", unitCents: 100, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 100 }] })).statusCode).toBe(400);
    expect((await p.B("POST", "/sales", { appointmentId: appt, visitDate: day, lines: [{ kind: "custom", name: "x", unitCents: 100, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 100 }] })).statusCode).toBe(404);
    expect((await p.B("POST", "/notes", { clientId: x })).statusCode).toBe(400);
    expect((await p.B("POST", "/appointments", { staffUserId: p.bId, clientId: x, date: plusDays(utcToday(), 5), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).statusCode).toBe(404);
    // Sales and receipts keep the money but not the name.
    const sales = (await p.B("GET", `/sales?from=${utcToday()}&to=${utcToday()}`)).json().sales;
    expect(sales[0].clientName).toBe("Another provider's client");
    expect((await p.B("GET", `/sales/${sale}`)).json().clientName).toBe("Another provider's client");
    // A cannot book this client with B either, until the client agrees.
    expect((await p.A("POST", "/appointments", { staffUserId: p.bId, clientId: x, date: plusDays(utcToday(), 6), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().error).toBe("client_not_shared");

    // The owner is held to the same rule: B's own client is invisible to A.
    const y = (await p.B("POST", "/clients", { name: "Morgan Own" })).json().id;
    expect((await p.A("GET", `/clients/${y}`)).statusCode).toBe(404);
    expect((await p.A("GET", "/clients")).json().clients.map((c: { id: string }) => c.id)).toEqual([x]);
  });

  it("sharing needs the client's OK and the client's own provider; it can be stopped", async () => {
    const p = await practice();
    const x = (await p.A("POST", "/clients", { name: "Jamie Private" })).json().id;
    expect((await p.A("PUT", `/clients/${x}/sharing`, { shareAll: false, sharedWith: [p.bId], clientAgreed: false })).json().error).toBe("consent_needed");
    const shared = await p.A("PUT", `/clients/${x}/sharing`, { shareAll: false, sharedWith: [p.bId], clientAgreed: true });
    expect(shared.statusCode).toBe(200);
    expect(shared.json().people.find((q: { userId: string }) => q.userId === p.bId).access).toBe("shared");
    // B now sees the client, but cannot change who else does (not the client's own provider).
    expect((await p.B("GET", `/clients/${x}`)).statusCode).toBe(200);
    expect((await p.B("GET", `/clients/${x}/sharing`)).json().canChange).toBe(false);
    expect((await p.B("PUT", `/clients/${x}/sharing`, { shareAll: true, sharedWith: [], clientAgreed: true })).statusCode).toBe(403);
    // Booking with B is fine now.
    expect((await p.A("POST", "/appointments", { staffUserId: p.bId, clientId: x, date: plusDays(utcToday(), 6), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).statusCode).toBe(201);
    // Stopping needs no OK; B loses access.
    expect((await p.A("PUT", `/clients/${x}/sharing`, { shareAll: false, sharedWith: [], clientAgreed: false })).statusCode).toBe(200);
    expect((await p.B("GET", `/clients/${x}`)).statusCode).toBe(404);
    // Everyone at once.
    await p.A("PUT", `/clients/${x}/sharing`, { shareAll: true, sharedWith: [], clientAgreed: true });
    expect((await p.B("GET", `/clients/${x}`)).statusCode).toBe(200);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'client.sharing_update' AND resource_id = $1 ORDER BY seq", [x])).rows.map((r) => r.metadata);
    expect(audit).toEqual([
      { shareAll: false, sharedWith: 1, clientAgreed: true },
      { shareAll: false, sharedWith: 0, clientAgreed: false },
      { shareAll: true, sharedWith: 0, clientAgreed: true },
    ]);
  });

  it("the client's own consent form can share with everyone here, or not", async () => {
    const p = await practice();
    const x = (await p.A("POST", "/clients", { name: "Jamie Private" })).json().id;
    const sign = async (share: boolean) => {
      const { token } = (await p.A("POST", `/clients/${x}/intake/requests`, { kinds: ["consent"], mode: "link" })).json();
      const open = (await app.inject({ method: "POST", url: "/api/intake/open", headers: H, payload: { token } })).json();
      expect(open.askSharing).toBe(true); // two providers here
      const res = await app.inject({
        method: "POST", url: "/api/intake/submit", headers: H,
        payload: { token, consent: { agreed: true, privacyNoticeReceived: false, shareWithPractice: share }, signature: { name: "Jamie Private", signer: "client", relationship: "" } },
      });
      expect(res.statusCode).toBe(200);
    };
    await sign(true);
    expect((await p.B("GET", `/clients/${x}`)).statusCode).toBe(200);
    expect((await p.A("GET", `/clients/${x}/sharing`)).json()).toMatchObject({ shareAll: true, shareAllSource: "consent_form" });
    await sign(false);
    expect((await p.B("GET", `/clients/${x}`)).statusCode).toBe(404);
  });

  it("online booking keeps each provider's records apart: a returning client booking with another provider gets a separate record", async () => {
    const p = await practice();
    const x = (await p.A("POST", "/clients", { name: "Jamie Private", email: "jamie@example.com", phone: "555-010-0001" })).json().id;
    const week = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 }));
    await p.B("PUT", `/staff/${p.bId}/hours`, { hours: week });
    const svc = (await p.A("POST", "/services", { name: "Adjustment", durationMinutes: 30 })).json().id;
    await p.A("PUT", `/services/${svc}`, { name: "Adjustment", durationMinutes: 30, priceCents: 0, taxable: false, specialty: "chiropractic" });
    const slug = `privacy-${Date.now()}`;
    await p.A("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
    const day = plusDays(utcToday(), 3);
    const res = await app.inject({ method: "POST", url: `/api/book/${slug}`, headers: H, payload: { agreePolicy: true, serviceId: svc, date: day, startMinute: 600, name: "Jamie Private", email: "jamie@example.com", phone: "555-010-0001" } });
    expect(res.statusCode).toBe(201);
    const bClients = (await p.B("GET", "/clients")).json().clients;
    expect(bClients).toHaveLength(1);
    expect(bClients[0].id).not.toBe(x); // B's own record
    expect((await p.A("GET", "/clients")).json().clients.map((c: { id: string }) => c.id)).toEqual([x]);
    // A sees B's new visit as Busy.
    expect((await p.A("GET", `/appointments?from=${day}&to=${day}`)).json().visits[0]).toMatchObject({ busy: true, clientName: "Busy" });
  });
});
