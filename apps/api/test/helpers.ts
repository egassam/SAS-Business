import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FieldCrypto } from "../src/crypto.js";
import { createDb, migrate, type Db } from "../src/db.js";
import type { AiProvider, CoachRequest } from "../src/ai/provider.js";

export class RecordingAi implements AiProvider {
  readonly name = "recording";
  last: CoachRequest | null = null;
  async coach(req: CoachRequest) {
    this.last = req;
    return { text: "ok", provider: this.name };
  }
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
  const app = await buildApp({ config, db, ai });
  return { app, db, ai, crypto: new FieldCrypto(config.DATA_KEY) };
}

export const H = { "x-sas-request": "1" };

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
