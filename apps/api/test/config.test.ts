import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hostedProblems, loadConfig } from "../src/config.js";

const base = { DATABASE_URL: "postgres://x@localhost/db", DATA_KEY: randomBytes(32).toString("base64") };
const online = { ...base, HOSTED: "true", NODE_ENV: "production", PUBLIC_URL: "https://app.example.com", AUDIT_ARCHIVE_AFTER_MONTHS: "12", AUDIT_ARCHIVE_DIR: "/tmp/archive" };

describe("hosted settings check", () => {
  it("leaves the computer install alone (production, plain-http cookies, update check)", () => {
    const c = loadConfig({ ...base, NODE_ENV: "production", COOKIE_SECURE: "false", UPDATE_CHECK_URL: "https://nosasbusiness.com/app-latest.json" } as NodeJS.ProcessEnv);
    expect(hostedProblems(c)).toEqual([]);
  });

  it("starts online with safe settings", () => {
    expect(() => loadConfig(online as NodeJS.ProcessEnv)).not.toThrow();
  });

  it("refuses to start online with unsafe settings", () => {
    const refuse = (env: Record<string, string | undefined>, says: RegExp) => expect(() => loadConfig({ ...online, ...env } as NodeJS.ProcessEnv)).toThrow(says);
    refuse({ NODE_ENV: "development" }, /NODE_ENV must be production/);
    refuse({ COOKIE_SECURE: "false" }, /COOKIE_SECURE/);
    refuse({ PUBLIC_URL: undefined }, /PUBLIC_URL must be set/);
    refuse({ PUBLIC_URL: "http://app.example.com" }, /PUBLIC_URL must start with https/);
    refuse({ UPDATE_CHECK_URL: "https://nosasbusiness.com/app-latest.json" }, /UPDATE_CHECK_URL/);
    refuse({ AUDIT_ARCHIVE_AFTER_MONTHS: "0", AUDIT_ARCHIVE_DIR: undefined }, /AUDIT_ARCHIVE_AFTER_MONTHS/);
    refuse({ AUDIT_CHECK_HOURS: "0" }, /AUDIT_CHECK_HOURS/);
  });
});
