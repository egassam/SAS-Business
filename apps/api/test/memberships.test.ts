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

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

const PLAN = {
  name: "Unlimited", access: "unlimited", period: "month", priceCents: 4900, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
  discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false,
};

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const client = async (name: string) => (await req("POST", "/clients", { name })).json().id as string;
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const plan = async (extra: object = {}) => {
    const r = await req("POST", "/membership-plans", { ...PLAN, ...extra });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  const signUpMember = (planId: string, clientId: string, extra: object = {}) =>
    req("POST", "/memberships", { planId, clientId, agreed: true, signedName: "Jamie Rivera", ...extra });
  return { cookie, businessId, base, req, client, member, plan, signUpMember };
}

describe("memberships", () => {
  it("the owner makes plans with every extra off; only the owner can", async () => {
    const t = await setup();
    const id = await t.plan();
    const plans = (await t.req("GET", "/membership-plans")).json().plans;
    expect(plans[0]).toMatchObject({ id, name: "Unlimited", signupFeeCents: 0, minTermMonths: 0, discountPercent: 0, summary: "Unlimited visits · $49.00 a month" });
    expect(plans[0].terms.join(" ")).toContain("No contract");
    const staff = await t.member("staff");
    expect((await t.req("POST", "/membership-plans", PLAN, staff)).statusCode).toBe(403);
    expect((await t.req("POST", "/membership-plans", { ...PLAN, earlyCancelFeeCents: 500 })).json().message).toMatch(/minimum term/);
  });

  it("the generic waiver is used until the owner changes it; members keep the version they signed", async () => {
    const t = await setup();
    const s = (await t.req("GET", "/memberships/settings")).json();
    expect(s).toMatchObject({ cancelOnline: false, graceDays: 7, waiver: { isDefault: true } });
    expect(s.waiver.body).toContain("Iron Oak Gym");
    const planId = await t.plan();
    const jamie = await t.client("Jamie Rivera");
    const id = (await t.signUpMember(planId, jamie)).json().id;
    expect((await t.req("PUT", "/memberships/waiver", { body: "Our own waiver." })).statusCode).toBe(200);
    expect((await t.req("GET", "/memberships/settings")).json().waiver).toMatchObject({ body: "Our own waiver.", isDefault: false });
    const signed = (await t.req("GET", `/memberships/${id}/waiver`)).json();
    expect(signed.body).toContain("RELEASE OF LIABILITY");
    expect(signed.signedName).toBe("Jamie Rivera");
    expect((await t.req("PUT", "/memberships/waiver", { useDefault: true })).statusCode).toBe(200);
    expect((await t.req("GET", "/memberships/settings")).json().waiver.isDefault).toBe(true);
    expect((await t.req("PUT", "/memberships/settings", { cancelOnline: true, graceDays: 3 })).statusCode).toBe(200);
    expect((await t.req("GET", "/memberships/settings")).json()).toMatchObject({ cancelOnline: true, graceDays: 3 });
  });

  it("signing up needs agreement; it charges the sign-up fee and the first month, paid by hand at checkout, with the member discount", async () => {
    const t = await setup();
    const planId = await t.plan({ signupFeeCents: 2500, discountPercent: 10, taxable: true });
    const jamie = await t.client("Jamie Rivera");
    expect((await t.req("POST", "/memberships", { planId, clientId: jamie, agreed: false, signedName: "Jamie" })).statusCode).toBe(400);
    const r = await t.signUpMember(planId, jamie);
    expect(r.statusCode).toBe(201);
    expect((await t.signUpMember(planId, jamie)).statusCode).toBe(409); // already a member

    const mine = (await t.req("GET", `/clients/${jamie}/membership`)).json();
    expect(mine.membership).toMatchObject({ planName: "Unlimited", status: "active", payer: true, discountPercent: 10 });
    expect(mine.dues.map((d: { kind: string; cents: number }) => [d.kind, d.cents]).sort()).toEqual([["period", 4900], ["signup", 2500]]);

    // Paid at checkout: the amounts must match; each charge is paid once.
    await t.req("PUT", "/pos/settings", { taxRateBps: 1000, venmoUsername: "", cashtag: "" });
    const lines = mine.dues.map((d: { id: string; cents: number; taxable: boolean }) => ({ kind: "membership", name: "Membership", unitCents: d.cents, quantity: 1, taxable: d.taxable, membershipChargeId: d.id }));
    expect((await t.req("POST", "/sales", { clientId: jamie, lines: [{ ...lines[0], unitCents: 1 }], payments: [{ method: "cash", amountCents: 1 }] })).statusCode).toBe(400);
    const sale = await t.req("POST", "/sales", { clientId: jamie, lines, payments: [{ method: "cash", amountCents: 8140 }] });
    expect(sale.statusCode).toBe(201);
    expect(sale.json().taxCents).toBe(740);
    expect((await t.req("POST", "/sales", { clientId: jamie, lines: [lines[0]], payments: [{ method: "cash", amountCents: lines[0].unitCents * 1.1 }] })).statusCode).toBe(409);
    expect((await t.req("GET", `/clients/${jamie}/membership`)).json().dues).toEqual([]);

    const pl = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    const rows = pl.tables.flatMap((tb: { rows: Array<{ cells: unknown[] }> }) => tb.rows.map((x) => x.cells));
    expect(rows).toContainEqual(["Memberships", 7400]);
  });

  it("households: extra people at a set price each, each with their own check-in code; flat family plans cover up to a number", async () => {
    const t = await setup();
    const addon = await t.plan({ name: "Household", family: "addon", addonCents: 2000, maxPeople: 3 });
    const [a, b, c, d] = [await t.client("Pat Payer"), await t.client("Sam Second"), await t.client("Tia Third"), await t.client("Una Fourth")];
    expect((await t.signUpMember(addon, a, { otherClientIds: [b, c, d] })).json().message).toMatch(/up to 3/);
    const id = (await t.signUpMember(addon, a, { otherClientIds: [b] })).json().id;
    let m = (await t.req("GET", `/memberships/${id}`)).json();
    expect(m.people).toHaveLength(2);
    expect(m.charges[0]).toMatchObject({ kind: "period", cents: 6900 });
    expect((await t.req("POST", `/memberships/${id}/people`, { clientId: c })).statusCode).toBe(201);
    expect((await t.req("POST", `/memberships/${id}/people`, { clientId: d })).json().message).toMatch(/up to 3/);
    m = (await t.req("GET", `/memberships/${id}`)).json();
    expect(m.price.periodCents).toBe(8900);
    const cards = (await t.req("GET", `/memberships/${id}/cards`)).json().cards;
    expect(cards).toHaveLength(3);
    expect(new Set(cards.map((x: { code: string }) => x.code)).size).toBe(3);
    expect(cards[0].qrSvg).toContain("<svg");
    // The payer stays; others can be taken off.
    const payer = m.people.find((p: { payer: boolean }) => p.payer);
    expect((await t.req("DELETE", `/memberships/${id}/people/${payer.id}`)).statusCode).toBe(400);
    const sam = m.people.find((p: { name: string }) => p.name === "Sam Second");
    expect((await t.req("DELETE", `/memberships/${id}/people/${sam.id}`)).statusCode).toBe(200);
    const samCard = cards.find((x: { name: string }) => x.name === "Sam Second");
    expect((await t.req("POST", "/check-in", { code: samCard.code })).statusCode).toBe(404);

    const flat = await t.plan({ name: "Family", family: "flat", maxPeople: 4, priceCents: 9900 });
    const fid = (await t.signUpMember(flat, d, { otherClientIds: [sam.clientId] })).json().id;
    expect((await t.req("GET", `/memberships/${fid}`)).json().charges[0].cents).toBe(9900);
  });

  it("check-in by code or name counts visits, stops at the monthly limit, and staff can let someone in anyway", async () => {
    const t = await setup();
    const planId = await t.plan({ name: "Two a month", access: "visits", visitsPerMonth: 2 });
    const jamie = await t.client("Jamie Rivera");
    const id = (await t.signUpMember(planId, jamie)).json().id;
    const code = (await t.req("GET", `/memberships/${id}/cards`)).json().cards[0].code as string;
    const desk = await t.member("front_desk");
    await db.query("UPDATE memberships SET agreement_signed_at = now() WHERE role = 'front_desk' AND business_id = $1", [t.businessId]);
    expect((await t.req("POST", "/check-in", { code: code.toLowerCase().replace(/-/g, " ") }, desk)).json()).toMatchObject({ checkedIn: true, name: "Jamie Rivera", visitsThisMonth: 1, visitsAllowed: 2 });
    const found = (await t.req("GET", "/check-in/search?q=jam", undefined, desk)).json().members;
    expect(found).toHaveLength(1);
    expect((await t.req("POST", "/check-in", { memberId: found[0].memberId }, desk)).json()).toMatchObject({ checkedIn: true, visitsThisMonth: 2 });
    const third = (await t.req("POST", "/check-in", { code }, desk)).json();
    expect(third).toMatchObject({ checkedIn: false, visitsThisMonth: 2 });
    expect(third.reason).toMatch(/All 2 visits/);
    expect((await t.req("POST", "/check-in", { code, override: true }, desk)).json()).toMatchObject({ checkedIn: true, overridden: true, visitsThisMonth: 3 });
    expect((await t.req("POST", "/check-in", { code: "MBR-2222-2222-2222" }, desk)).statusCode).toBe(404);
    expect((await t.req("POST", "/check-in", { code: "nope" }, desk)).statusCode).toBe(400);
    const bookkeeper = await t.member("bookkeeper");
    expect((await t.req("POST", "/check-in", { code }, bookkeeper)).statusCode).toBe(403);
  });

  it("past due: still let in within the owner's days, then access stops until paid", async () => {
    const t = await setup();
    const planId = await t.plan();
    const jamie = await t.client("Jamie Rivera");
    const id = (await t.signUpMember(planId, jamie)).json().id;
    const code = (await t.req("GET", `/memberships/${id}/cards`)).json().cards[0].code as string;
    await db.query("UPDATE membership_charges SET due_date = $2 WHERE account_id = $1", [id, plusDays(today(), -3)]);
    expect((await t.req("POST", "/check-in", { code })).json()).toMatchObject({ checkedIn: true, status: "past_due", pastDue: true });
    await db.query("UPDATE membership_charges SET due_date = $2 WHERE account_id = $1", [id, plusDays(today(), -8)]);
    const r = (await t.req("POST", "/check-in", { code })).json();
    expect(r).toMatchObject({ checkedIn: false, status: "stopped" });
    expect(r.reason).toMatch(/more than 7 days late/);
    expect((await t.req("GET", `/clients/${jamie}/membership`)).json().membership.discountPercent).toBe(0);
    const list = (await t.req("GET", "/memberships")).json().memberships;
    expect(list[0]).toMatchObject({ status: "stopped", dueCents: 4900 });
    // Waived: back to active.
    const charge = (await t.req("GET", `/memberships/${id}`)).json().charges[0];
    expect((await t.req("POST", `/membership-charges/${charge.id}/waive`)).statusCode).toBe(200);
    expect((await t.req("POST", "/check-in", { code })).json().checkedIn).toBe(true);
  });

  it("freezing stops billing and check-in; unfreezing restarts after what was paid; past months are charged when their day comes", async () => {
    const t = await setup();
    const planId = await t.plan();
    const jamie = await t.client("Jamie Rivera");
    const id = (await t.signUpMember(planId, jamie)).json().id;
    const code = (await t.req("GET", `/memberships/${id}/cards`)).json().cards[0].code as string;
    // Started three months ago: three months charged when looked at.
    const start = plusDays(today(), -75);
    await db.query("DELETE FROM membership_charges WHERE account_id = $1", [id]);
    await db.query("UPDATE member_accounts SET start_date = $2, billing_anchor = $2, periods_charged = 0 WHERE id = $1", [id, start]);
    let m = (await t.req("GET", `/memberships/${id}`)).json();
    expect(m.charges.filter((c: { kind: string }) => c.kind === "period")).toHaveLength(3);
    await db.query("UPDATE membership_charges SET status = 'paid' WHERE account_id = $1", [id]);

    expect((await t.req("POST", `/memberships/${id}/freeze`, {})).statusCode).toBe(200);
    expect((await t.req("POST", "/check-in", { code })).json()).toMatchObject({ checkedIn: false, status: "frozen" });
    expect((await t.req("POST", `/memberships/${id}/unfreeze`, {})).statusCode).toBe(200);
    m = (await t.req("GET", `/memberships/${id}`)).json();
    expect(m.status).toBe("active");
    expect(m.charges.filter((c: { kind: string }) => c.kind === "period")).toHaveLength(3); // paid through a later date: nothing new yet
    expect(m.nextBill > today()).toBe(true);
    // A freeze with an end date ends on its own.
    expect((await t.req("POST", `/memberships/${id}/freeze`, { until: plusDays(today(), 10) })).statusCode).toBe(200);
    await db.query("UPDATE member_accounts SET frozen_until = $2 WHERE id = $1", [id, today()]);
    expect((await t.req("GET", `/memberships/${id}`)).json().status).toBe("active");
  });

  it("cancelling: before the minimum term adds the early-cancel fee (which can be waived); at the period's end keeps access until then", async () => {
    const t = await setup();
    const planId = await t.plan({ minTermMonths: 12, earlyCancelFeeCents: 9900 });
    const jamie = await t.client("Jamie Rivera");
    const id = (await t.signUpMember(planId, jamie)).json().id;
    const c = (await t.req("POST", `/memberships/${id}/cancel`, { when: "period_end" })).json();
    expect(c.endsOn > today()).toBe(true);
    expect(c.earlyFeeCents).toBe(9900);
    const m = (await t.req("GET", `/memberships/${id}`)).json();
    expect(m).toMatchObject({ cancelled: true, status: "active", nextBill: null });
    expect(m.charges.some((x: { kind: string; status: string }) => x.kind === "early_cancel" && x.status === "due")).toBe(true);
    expect((await t.req("POST", `/memberships/${id}/cancel`, { when: "now" })).statusCode).toBe(409);

    const sam = await t.client("Sam Second");
    const id2 = (await t.signUpMember(planId, sam)).json().id;
    expect((await t.req("POST", `/memberships/${id2}/cancel`, { when: "now", waiveEarlyFee: true })).json()).toMatchObject({ endsOn: today(), earlyFeeCents: 0 });
    // Ended tomorrow; the person can sign up again then.
    await db.query("UPDATE member_accounts SET ends_on = $2 WHERE id = $1", [id2, plusDays(today(), -1)]);
    expect((await t.req("GET", `/memberships/${id2}`)).json().status).toBe("ended");
    expect((await t.signUpMember(planId, sam)).statusCode).toBe(201);
  });

  it("where HIPAA applies, each provider sees only their own clients' memberships; where it does not, everyone who sells sees them", async () => {
    const t = await setup();
    const planId = await t.plan();
    const jamie = await t.client("Jamie Rivera");
    const id = (await t.signUpMember(planId, jamie)).json().id;
    const staff = await t.member("staff");
    await db.query("UPDATE businesses SET hipaa = false WHERE id = $1", [t.businessId]);
    expect((await t.req("GET", "/memberships", undefined, staff)).json().memberships).toHaveLength(1);
    expect((await t.req("GET", `/memberships/${id}`, undefined, staff)).statusCode).toBe(200);
    await db.query("UPDATE businesses SET hipaa = true WHERE id = $1", [t.businessId]);
    expect((await t.req("GET", "/memberships", undefined, staff)).json().memberships).toHaveLength(0);
    expect((await t.req("GET", `/memberships/${id}`, undefined, staff)).statusCode).toBe(404);
    expect((await t.req("GET", "/check-in/search?q=jamie", undefined, staff)).json().members).toHaveLength(0);
    const audit = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'membership.%'", [t.businessId]);
    expect(JSON.stringify(audit.rows)).not.toContain("Jamie");
  });
});
