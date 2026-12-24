import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FieldCrypto } from "../src/crypto.js";
import { createDb, migrate, type Db } from "../src/db.js";
import type { AiProvider, CoachRequest, GiftIdeasRequest, PostIdeasRequest, ProgramDraftRequest } from "../src/ai/provider.js";

export class RecordingAi implements AiProvider {
  readonly name = "recording";
  last: CoachRequest | null = null;
  async coach(req: CoachRequest) {
    this.last = req;
    return { text: "ok", provider: this.name };
  }
  lastGift: GiftIdeasRequest | null = null;
  async giftIdeas(req: GiftIdeasRequest) {
    this.lastGift = req;
    return { ideas: [{ design: "lotus" as const, headline: "Peace and Renewal", message: "Breathe easy." }], provider: this.name };
  }
  lastProgram: ProgramDraftRequest | null = null;
  async programDraft(req: ProgramDraftRequest) {
    this.lastProgram = req;
    return { program: { name: "Draft", about: "", days: [{ name: "Day 1", items: [{ exerciseId: req.exercises[0]!.id, sets: 3, target: "8 reps", note: "" }] }] }, provider: this.name };
  }
  lastPost: PostIdeasRequest | null = null;
  async postIdeas(req: PostIdeasRequest) {
    this.lastPost = req;
    return req.kind === "caption"
      ? { captions: ["Fresh start ✨ Book today! #Test"], words: [], provider: this.name }
      : { captions: [], words: [{ headline: "Fresh start", badge: "20% off", body: "At Test.", cta: "Book online" }], provider: this.name };
  }
}

/** Two-step sign-in codes "emailed" in tests, newest last, by address. */
export const sentCodes: Array<{ to: string; code: string; purpose: string }> = [];
export function lastCode(to: string, purpose?: string): string {
  const hit = [...sentCodes].reverse().find((c) => c.to === to && (!purpose || c.purpose === purpose));
  if (!hit) throw new Error(`no code sent to ${to}`);
  return hit.code;
}

/** Password reset links and "changed" notices "emailed" during tests, newest last. */
export const accountMails: Array<{ to: string; kind: "reset" | "changed"; link?: string }> = [];

/** Client portal sign-in codes "emailed" during tests. */
export const portalCodes: Array<{ to: string; code: string; businessId: string }> = [];
export function lastPortalCode(to: string): string {
  const hit = [...portalCodes].reverse().find((c) => c.to.toLowerCase() === to.toLowerCase());
  if (!hit) throw new Error(`no portal code sent to ${to}`);
  return hit.code;
}

export async function setupApp(env: Record<string, string> = {}): Promise<{ app: FastifyInstance; db: Db; ai: RecordingAi; crypto: FieldCrypto }> {
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/sas_business_test",
    DATA_KEY: randomBytes(32).toString("base64"),
    AUTH_RATE_LIMIT_PER_MINUTE: "1000",
    REMINDER_INTERVAL_SECONDS: "0",
    INTAKE_SUBMIT_RATE_LIMIT_PER_MINUTE: "1000",
    BOOKING_RATE_LIMIT_PER_MINUTE: "1000",
    ...env,
  } as NodeJS.ProcessEnv);
  const db = createDb(config.DATABASE_URL);
  await migrate(db);
  const ai = new RecordingAi();
  const app = await buildApp({ config, db, ai, codeMailer: async (_userId, to, code, purpose) => void sentCodes.push({ to, code, purpose }),
    portalMailer: async (to, business, code) => void portalCodes.push({ to, code, businessId: business.id }),
    accountMailer: async (_userId, to, kind, link) => void accountMails.push({ to, kind, link }),
  });
  return { app, db, ai, crypto: new FieldCrypto(config.DATA_KEY) };
}

export const H = { "x-sas-request": "1" };

/** Turns on two-step sign-in with the emailed code. */
export async function turnOnTwoStep(app: FastifyInstance, cookie: string): Promise<void> {
  const setup = await app.inject({ method: "POST", url: "/api/auth/mfa/setup", headers: { ...H, cookie } });
  if (setup.statusCode !== 200) throw new Error(`mfa setup failed: ${setup.body}`);
  const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
  const res = await app.inject({ method: "POST", url: "/api/auth/mfa/enable", headers: { ...H, cookie }, payload: { code: lastCode(me.json().user.email, "enable") } });
  if (res.statusCode !== 200) throw new Error(`mfa enable failed: ${res.body}`);
}

let counter = 0;
export function uniqueEmail(): string {
  counter += 1;
  return `tester${Date.now()}${counter}@example.com`;
}

export async function signUp(app: FastifyInstance, email = uniqueEmail(), password = "correct horse battery") {
  const res = await app.inject({ method: "POST", url: "/api/auth/register", headers: H, payload: { name: "Test Owner", email, password } });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === "sas_sid");
  if (!cookie) throw new Error("no session cookie");
  return { email, password, cookie: `sas_sid=${cookie.value}`, setCookie: cookie };
}

/** Records the client's OK to share with these people (as the client's own provider would on the client page). */
export async function shareClient(app: FastifyInstance, cookie: string, businessId: string, clientId: string, userIds: string[]) {
  const res = await app.inject({
    method: "PUT",
    url: `/api/businesses/${businessId}/clients/${clientId}/sharing`,
    headers: { ...H, cookie },
    payload: { shareAll: false, sharedWith: userIds, clientAgreed: true },
  });
  if (res.statusCode !== 200) throw new Error(`sharing failed: ${res.body}`);
}

/** Turns every part on (More, Modules), for a test business whose type starts without the health or gym parts. */
export const allPartsOn = (db: Db, businessId: string) => db.query("UPDATE businesses SET menu_off = '{insurance,job_addresses,estimates}' WHERE id = $1", [businessId]);

type Method = "GET" | "POST" | "PUT" | "DELETE";
/** A signed-up owner with a new business, ways to call it, add clients and team members, and sign a client in to the portal. Fake data only. */
export async function newBusiness(app: FastifyInstance, db: Db, payload: Record<string, unknown>) {
  const { cookie } = await signUp(app);
  const made = await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Fake Studio", timezone: "UTC", ...payload } });
  if (made.statusCode !== 201) throw new Error(`business failed: ${made.body}`);
  const id = made.json().id as string;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: Method, url: string, body?: object, c = cookie) => app.inject({ method, url: `/api/businesses/${id}${url}`, headers: { ...H, cookie: c }, ...(body ? { payload: body } : {}) });
  const client = async (name = "Jamie Rivera", extra: object = {}) => {
    const r = await req("POST", "/clients", { name, email: uniqueEmail(), ...extra });
    if (r.statusCode !== 201) throw new Error(`client failed: ${r.body}`);
    return r.json().id as string;
  };
  const member = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3,now())", [id, userId, role]);
    return { cookie: u.cookie as string, userId };
  };
  const slug = `fake-${randomBytes(6).toString("hex")}`;
  await db.query("UPDATE businesses SET booking_slug = $2, portal_enabled = true WHERE id = $1", [id, slug]);
  const portal = async (email: string) => {
    const call = (method: Method, url: string, body?: object, c = "") => app.inject({ method, url: `/api/portal/${slug}${url}`, headers: { ...H, cookie: c }, ...(body ? { payload: body } : {}) });
    await call("POST", "/code", { email });
    const login = await call("POST", "/login", { email, code: lastPortalCode(email) });
    const signedIn = `sas_portal=${login.cookies.find((c) => c.name === "sas_portal")!.value}`;
    return (method: Method, url: string, body?: object) => call(method, url, body, signedIn);
  };
  const audits = async (action: string) => (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = $2", [id, action])).rows;
  return { id, cookie, ownerId, slug, req, client, member, portal, audits };
}
