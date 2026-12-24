import { guessServices } from "./beauty.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { HEALTH_PARTS, defaultMenuOff, SUBSCRIPTION_PRICES, TEMPLATE_SPECIALTY, fromDay, getTemplate, looksLikeTraining, toDay, weekdayOf } from "@sas/core";
import { recordAudit } from "./audit.js";
import { HttpError, requireAuth, requireMembership } from "./auth.js";
import { deleteBusiness } from "./closing.js";
import type { Db } from "./db.js";
import { isPlatformAdmin } from "./platform-billing.js";
import { openClientPages } from "./practice-view.js";
import { businessToday } from "./routes/memberships.js";
import { DEFAULT_SERVICES } from "./routes/scheduling.js";

/**
 * Practice business (owner, 2026-12-17: "two people ... are going to do testing on the accounting side and payroll.
 * Can we move that part into a sandbox so they can do whatever they want and it won't have any effect on my
 * business?"). A separate business, made by the No SAS Business admin, filled with fake data:
 * - plan status "practice": never billed, full access, and never makes anyone the platform admin;
 * - its owners can invite more owners (each tester gets everything, payroll included);
 * - nothing leaves the app: no email or texts (mailSettings and reminders skip it) and no outside connections
 *   (practiceGuard below: email settings, card payments, live bank connection, social, door, calendars, plans);
 * - Reset: a fresh practice business with new fake data and the same people; the old one is deleted at once.
 */

export const PRACTICE_NAME = "Practice business";
export const PRACTICE_BLOCKED_MESSAGE = "This is the practice business: nothing here can reach the outside world (email, texts, card payments, bank, social or other connections).";

/** Routes that would reach outside the app or set that up; refused in a practice business (any method but GET). */
const BLOCKED_IN_PRACTICE: readonly RegExp[] = [
  /^\/api\/businesses\/:id\/email\//,
  /^\/api\/businesses\/:id\/auto-emails\/:kind\/test$/,
  /^\/api\/businesses\/:id\/stripe$/,
  /^\/api\/businesses\/:id\/bank\/link\//,
  /^\/api\/businesses\/:id\/bank\/payouts\/sync$/,
  /^\/api\/businesses\/:id\/social\//,
  /^\/api\/businesses\/:id\/door/,
  /^\/api\/businesses\/:id\/calendar-sync\//,
  /^\/api\/businesses\/:id\/card-requests/,
  /^\/api\/businesses\/:id\/subscription\//,
];

export async function isPractice(db: Pick<Db, "query">, businessId: string): Promise<boolean> {
  const r = await db.query("SELECT 1 FROM businesses WHERE id = $1 AND plan_status = 'practice'", [businessId]);
  return (r.rowCount ?? 0) > 0;
}

/** Refuses anything that would reach outside the app in a practice business. */
export async function practiceGuard(db: Db, req: FastifyRequest): Promise<void> {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const url = req.routeOptions?.url ?? "";
  if (!BLOCKED_IN_PRACTICE.some((r) => r.test(url))) return;
  const id = z.uuid().safeParse((req.params as { id?: string }).id);
  if (!id.success) return;
  if (await isPractice(db, id.data)) throw new HttpError(403, "practice", PRACTICE_BLOCKED_MESSAGE);
}

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const ahead = (days: number) => ago(-days);
const W4 = { form: "2020", filingStatus: "single", multipleJobs: false, dependentsCents: 0, otherIncomeCents: 0, deductionsCents: 0, extraCents: 0, allowances: 0, exempt: false };

/** Makes an empty practice business shaped like `from` (business type, parts, time zone, state). */
async function createShell(db: Db, from: { template_id: string; modules: string[]; timezone: string; state: string | null }, ownerIds: Array<{ userId: string; role: string }>): Promise<string> {
  const template = getTemplate(from.template_id) ?? getTemplate("other")!;
  const specialty = TEMPLATE_SPECIALTY[template.id] ?? null;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const id = (
      await client.query<{ id: string }>(
        `INSERT INTO businesses (name, template_id, healthcare, hipaa, modules, timezone, state, plan_status, trial_ends_at, menu_off)
         VALUES ($1,$2,$3,false,$4,$5,$6,'practice', now() + $7 * interval '1 day', $8) RETURNING id`,
        // Everything on, to practice with; outside health care, not the health forms.
        [PRACTICE_NAME, template.id, template.healthcare, from.modules, from.timezone, from.state, SUBSCRIPTION_PRICES.trialDays, [...(template.healthcare ? [] : HEALTH_PARTS), ...defaultMenuOff(template).filter((x) => x === "lessons" || x === "beauty")]],
      )
    ).rows[0]!.id;
    for (const m of ownerIds) {
      await client.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,$3,$4)", [id, m.userId, m.role, m.role === "owner" ? specialty : null]);
    }
    for (const svc of DEFAULT_SERVICES[template.id] ?? []) {
      await client.query("INSERT INTO services (business_id, name, duration_minutes, price_cents, specialty, training) VALUES ($1,$2,$3,$4,$5,$6)", [id, svc.name, svc.duration, svc.priceCents, specialty, looksLikeTraining(svc.name, specialty)]);
    }
    await guessServices(client, id, null);
    await client.query("COMMIT");
    return id;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Uses the app's own routes as the person asking; what didn't go in is added to `missed`. */
const caller =
  (app: FastifyInstance, headers: Record<string, string>, businessId: string, missed: string[]) =>
  async (method: "GET" | "POST" | "PUT", path: string, payload: object | null, what: string): Promise<Record<string, unknown> | null> => {
    const res = await app.inject({ method, url: `/api/businesses/${businessId}${path}`, headers, ...(payload ? { payload } : {}) });
    if (res.statusCode >= 300) {
      missed.push(what);
      return null;
    }
    return res.json();
  };

/** Training appointment types (owner, 2026-12-23: "create some appointments for them"; fake prices, practice business only). */
const TRAINING = [
  { name: "Personal training, 60 minutes", durationMinutes: 60, priceCents: 7000 },
  { name: "Personal training, 30 minutes", durationMinutes: 30, priceCents: 4000 },
  { name: "First training visit, 60 minutes", durationMinutes: 60, priceCents: 5000 },
  { name: "Partner training, 60 minutes", durationMinutes: 60, priceCents: 10000 },
];

/**
 * Workouts turned on, the training types, sample appointments with fake clients, and time set aside for videos. Done
 * again, only what's missing is added.
 */
export async function seedTraining(app: FastifyInstance, db: Db, req: FastifyRequest, businessId: string, userId: string): Promise<{ missed: string[]; appointments: number }> {
  const missed: string[] = [];
  const call = caller(app, { cookie: req.headers.cookie ?? "", "x-sas-request": "1" }, businessId, missed);
  await call("PUT", "/fitness", { on: true }, "workouts");
  if (!(await db.query("SELECT 1 FROM fitness_exercises WHERE business_id = $1", [businessId])).rowCount) await call("POST", "/fitness/exercises/starter", {}, "the exercise list");
  const services: string[] = [];
  for (const s of TRAINING) {
    const have = (await db.query<{ id: string }>("SELECT id FROM services WHERE business_id = $1 AND name = $2 AND active", [businessId, s.name])).rows[0]?.id;
    const id = have ?? ((await call("POST", "/services", s, s.name))?.id as string | undefined);
    if (id) services.push(id);
  }
  let appointments = 0;
  const clients = (await db.query<{ id: string }>("SELECT id FROM clients WHERE business_id = $1 AND archived_at IS NULL AND share_all ORDER BY created_at, id LIMIT 5", [businessId])).rows.map((r) => r.id);
  const today = toDay(await businessToday(db, businessId));
  if (services.length === TRAINING.length && clients.length) {
    for (const c of clients) {
      const trainers = (await db.query<{ user_id: string }>("SELECT user_id FROM fitness_trainers WHERE client_id = $1", [c])).rows.map((t) => t.user_id);
      if (!trainers.includes(userId)) await call("PUT", `/fitness/clients/${c}/trainers`, { trainers: [...trainers, userId] }, "a trainer");
    }
    // Days from today, start, type, client; the first one repeats weekly for a month.
    const samples: Array<[number, number, number, number]> = [[1, 9 * 60, 0, 0], [0, 17 * 60, 1, 1], [1, 10 * 60 + 30, 1, 4], [2, 9 * 60, 2, 2], [2, 11 * 60, 0, 3], [4, 16 * 60, 3, 4]];
    for (const [i, [days, start, type, client]] of samples.entries()) {
      const already = await db.query("SELECT 1 FROM appointments WHERE business_id = $1 AND service_id = $2 AND client_id = $3 AND cancelled_at IS NULL AND start_date >= $4", [businessId, services[type], clients[client % clients.length], fromDay(i === 0 ? today - 21 : today)]);
      if (already.rowCount) continue;
      // Someone may have booked that time while trying things out: the next free half hour.
      for (let at = start; ; at += 30) {
        const res = await app.inject({
          method: "POST", url: `/api/businesses/${businessId}/appointments`, headers: { cookie: req.headers.cookie ?? "", "x-sas-request": "1" },
          payload: {
            staffUserId: userId, clientId: clients[client % clients.length], serviceId: services[type], date: fromDay(today + days), startMinute: at, durationMinutes: TRAINING[type]!.durationMinutes, allowOutsideHours: true,
            ...(i === 0 ? { recurrence: { freq: "weekly", interval: 1, weekdays: [weekdayOf(today + days)], end: { type: "count", count: 4 } } } : {}),
          },
        });
        if (res.statusCode < 300) appointments++;
        else if (res.statusCode === 409 && at < 21 * 60) continue;
        else missed.push("an appointment");
        break;
      }
    }
  } else missed.push("the appointments");
  if (!(await db.query("SELECT 1 FROM staff_video_times WHERE business_id = $1 AND user_id = $2", [businessId, userId])).rowCount) {
    for (const days of [1, 3]) await call("POST", `/staff/${userId}/video-times`, { weekday: weekdayOf(today + days), startMinute: 12 * 60 + 30, durationMinutes: 30 }, "time to answer videos");
  }
  await recordAudit(db, { action: "practice.training", outcome: missed.length ? "failure" : "success", actorUserId: userId, businessId, resourceType: "business", resourceId: businessId, ip: req.ip, metadata: { appointments, missed: missed.length } });
  return { missed, appointments };
}

/**
 * Fills a practice business with fake data through the app's own routes, as the person asking (so the books,
 * audit log and encryption work exactly as they do for real records). Returns what didn't go in, if anything.
 */
export async function seedPractice(app: FastifyInstance, db: Db, req: FastifyRequest, businessId: string): Promise<string[]> {
  const headers = { cookie: req.headers.cookie ?? "", "x-sas-request": "1" };
  const missed: string[] = [];
  const call = caller(app, headers, businessId, missed);

  // Clients (fake names, example.com addresses, 555-01xx phone numbers).
  const names = ["Avery Sample", "Blake Testwell", "Casey Placeholder", "Devon Fakename", "Emery Practice", "Finley Demo"];
  const clientIds: string[] = [];
  for (const [i, name] of names.entries()) {
    const r = await call("POST", "/clients", { name, email: `client${i + 1}@example.com`, phone: `555-010${i}` }, `client ${name}`);
    if (r?.id) clientIds.push(r.id as string);
  }

  // Sales today, paid in different ways, some with tips.
  const services = (await db.query<{ id: string; name: string; price_cents: number }>("SELECT id, name, price_cents FROM services WHERE business_id = $1 ORDER BY name", [businessId])).rows;
  const methods = ["cash", "check", "venmo", "card_external", "cashapp", "other"] as const;
  for (const [i, clientId] of clientIds.entries()) {
    const svc = services[i % Math.max(1, services.length)];
    const price = svc && svc.price_cents > 0 ? svc.price_cents : 8000 + i * 1000;
    const tip = i % 2 === 0 ? 1500 : 0;
    const line = svc
      ? { kind: "service", name: svc.name, unitCents: price, quantity: 1, taxable: false, serviceId: svc.id }
      : { kind: "custom", name: "Session", unitCents: price, quantity: 1, taxable: false };
    await call("POST", "/sales", { clientId, lines: [line], payments: [{ method: methods[i % methods.length], amountCents: price + tip }], tipCents: tip }, "a sale");
  }
  await call("POST", "/sales", { lines: [{ kind: "custom", name: "Water bottle", unitCents: 2500, quantity: 2, taxable: false }], payments: [{ method: "cash", amountCents: 5000 }], tipCents: 0 }, "a product sale");

  // Expenses over the last two months.
  const expenses: Array<[number, string, number, string, string]> = [
    [55, "rent", 120000, "bank", "Main Street Properties (fake)"],
    [25, "rent", 120000, "bank", "Main Street Properties (fake)"],
    [40, "supplies", 18650, "card", "Supply Co (fake)"],
    [33, "utilities", 9420, "bank", "City Power (fake)"],
    [20, "software", 4900, "card", "Booking Tools (fake)"],
    [15, "advertising", 7500, "card", "Local Paper (fake)"],
    [12, "insurance", 32500, "check", "Safe Insurance (fake)"],
    [6, "laundry", 6400, "cash", "Clean Linens (fake)"],
    [3, "bank_fees", 1250, "bank", "Practice Bank (fake)"],
  ];
  for (const [days, category, amountCents, method, vendor] of expenses) {
    await call("POST", "/expenses", { date: ago(days), category, amountCents, method, vendor, note: "Fake practice expense" }, `an expense (${category})`);
  }

  // Vendors and bills: one past due, one coming up.
  const vendor = await call("POST", "/vendors", { name: "Towel Supply (fake)", email: "vendor@example.com", is1099: false }, "a vendor");
  const contractor = await call("POST", "/vendors", { name: "Jamie Contractor (fake)", is1099: true, tin: "98-7654321" }, "a 1099 vendor");
  if (vendor?.id) {
    await call("POST", "/bills", { vendorId: vendor.id, date: ago(45), dueDate: ago(15), number: "PRAC-1001", memo: "Fake bill", lines: [{ category: "supplies", cents: 24000 }] }, "a past-due bill");
    await call("POST", "/bills", { vendorId: vendor.id, date: ago(5), dueDate: ahead(25), number: "PRAC-1002", memo: "Fake bill", lines: [{ category: "laundry", cents: 8800 }, { category: "supplies", cents: 5600 }] }, "a bill");
  }
  if (contractor?.id) {
    await call("POST", "/bills", { vendorId: contractor.id, date: ago(10), dueDate: ahead(20), number: "PRAC-2001", memo: "Fake contract work", lines: [{ category: "contract_labor", cents: 60000 }] }, "a contractor bill");
  }

  // Payroll: settings and three people (fake Social Security and tax ID numbers). Pay runs and tax table
  // approvals are left for the testers.
  const state = (await db.query<{ state: string | null }>("SELECT state FROM businesses WHERE id = $1", [businessId])).rows[0]?.state ?? "TX";
  await call("PUT", "/payroll/settings", { legalName: "Practice Business LLC", ein: "12-3456789", address: "1 Practice Way, Anytown", payFrequency: "biweekly", depositSchedule: "monthly" }, "payroll settings");
  const people: Array<[object, string]> = [
    [{ kind: "employee", name: "Riley Employee", tin: "123-45-6789", workState: state, hourlyCents: 2200, w4: W4 }, "an hourly employee"],
    [{ kind: "employee", name: "Morgan Salaried", tin: "234-56-7890", workState: state, hourlyCents: 3000, w4: { ...W4, filingStatus: "married" } }, "a second employee"],
    [{ kind: "contractor", name: "Sam Contractor", tin: "98-7654322", workState: state, perServiceCents: 4500 }, "a contractor"],
  ];
  for (const [body, what] of people) {
    if (!(await call("POST", "/payroll/people", body, what)) && state !== "TX") {
      missed.pop();
      await call("POST", "/payroll/people", { ...body, workState: "TX" }, what);
    }
  }
  // Fake clients are seen by everyone in the practice business (normally only by the person who added them).
  await db.query("UPDATE clients SET share_all = true WHERE business_id = $1", [businessId]);
  await openClientPages(db, businessId);
  if (req.auth) missed.push(...(await seedTraining(app, db, req, businessId, req.auth.userId)).missed);
  await recordAudit(db, { action: "practice.seed", outcome: missed.length ? "failure" : "success", actorUserId: req.auth?.userId ?? null, businessId, resourceType: "business", resourceId: businessId, ip: req.ip, metadata: { missed: missed.length } });
  return missed;
}

export async function registerPractice(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
  /** For the No SAS Business admin: the practice business, if there is one. */
  app.get("/api/practice-business", async (req) => {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(404, "not_found");
    const b = (
      await db.query<{ id: string; created_at: Date; member: boolean; people: number }>(
        `SELECT b.id, b.created_at, EXISTS (SELECT 1 FROM memberships m WHERE m.business_id = b.id AND m.user_id = $1) AS member,
                (SELECT COUNT(*)::int FROM memberships m WHERE m.business_id = b.id) AS people
           FROM businesses b WHERE b.plan_status = 'practice' AND b.closed_at IS NULL ORDER BY b.created_at DESC LIMIT 1`,
        [auth.userId],
      )
    ).rows[0];
    return { practice: b ? { id: b.id, createdAt: b.created_at.toISOString(), member: b.member, people: b.people } : null };
  });

  /** The admin makes the practice business (one at a time), shaped like their own business, with fake data. */
  app.post("/api/practice-business", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(404, "not_found");
    if ((await db.query("SELECT 1 FROM businesses WHERE plan_status = 'practice' AND closed_at IS NULL")).rowCount) {
      throw new HttpError(409, "practice_exists", "There is already a practice business. Open it, or use Reset inside it to start over.");
    }
    const own = (
      await db.query<{ template_id: string; modules: string[]; timezone: string; state: string | null }>(
        `SELECT b.template_id, b.modules, b.timezone, b.state FROM businesses b JOIN memberships m ON m.business_id = b.id
          WHERE m.user_id = $1 AND m.role = 'owner' AND (b.plan_status = 'comped' OR b.is_platform) ORDER BY b.is_platform, b.created_at LIMIT 1`,
        [auth.userId],
      )
    ).rows[0]!;
    const modules = own.modules.includes("accounting") ? own.modules : [...own.modules, "accounting"];
    const id = await createShell(db, { ...own, modules }, [{ userId: auth.userId, role: "owner" }]);
    await recordAudit(db, { action: "practice.create", outcome: "success", actorUserId: auth.userId, businessId: id, resourceType: "business", resourceId: id, ip: req.ip });
    const missed = await seedPractice(app, db, req, id);
    return reply.status(201).send({ id, missed });
  });

  /** Training samples added to a practice business that's already in use; nothing in it is erased. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/practice/training", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    if (!(await isPractice(db, m.businessId))) throw new HttpError(403, "not_practice", "Only the practice business can have fake data added.");
    return seedTraining(app, db, req, m.businessId, m.userId);
  });

  /** Reset (any owner of the practice business): a fresh one with new fake data and the same people; the old one is deleted. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/practice/reset", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const old = (
      await db.query<{ template_id: string; modules: string[]; timezone: string; state: string | null; plan_status: string }>(
        "SELECT template_id, modules, timezone, state, plan_status FROM businesses WHERE id = $1",
        [m.businessId],
      )
    ).rows[0]!;
    if (old.plan_status !== "practice") throw new HttpError(403, "not_practice", "Only the practice business can be reset.");
    const members = (await db.query<{ user_id: string; role: string }>("SELECT user_id, role FROM memberships WHERE business_id = $1 ORDER BY created_at", [m.businessId])).rows;
    // The person resetting first (they own the fresh one), then everyone else with the same role.
    const people = [{ userId: m.userId, role: "owner" }, ...members.filter((p) => p.user_id !== m.userId).map((p) => ({ userId: p.user_id, role: p.role }))];
    const id = await createShell(db, old, people);
    // Invitations not yet used move to the fresh business, so their links keep working.
    await db.query("UPDATE team_invitations SET business_id = $2 WHERE business_id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL", [m.businessId, id]);
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [m.businessId]);
    await deleteBusiness(db, m.businessId);
    await recordAudit(db, { action: "practice.reset", outcome: "success", actorUserId: m.userId, businessId: id, resourceType: "business", resourceId: id, ip: req.ip, metadata: { previous: m.businessId } });
    const missed = await seedPractice(app, db, req, id);
    return reply.status(201).send({ id, missed });
  });
}
