import { describe, expect, it } from "vitest";
import { onRequestPost, type KV } from "../functions/api/early-list.js";
import { BUSINESS_TYPES, checkSignup, signupKey } from "../src/early-list.js";

const now = new Date("2026-12-02T15:00:00Z");
const good = { name: "Jamie Rivera", email: "Jamie@Example.com", businessType: "Massage or bodywork" };

class MemoryKV implements KV {
  data = new Map<string, string>();
  async get(k: string) { return this.data.get(k) ?? null; }
  async put(k: string, v: string) { this.data.set(k, v); }
}

const post = (body: string, type: string) => new Request("https://nosasbusiness.com/api/early-list", { method: "POST", body, headers: { "content-type": type } });
const postJson = (b: unknown) => post(JSON.stringify(b), "application/json");

describe("checkSignup", () => {
  it("accepts a sign-up and tidies the email", () => {
    expect(checkSignup({ ...good, name: "  Jamie Rivera " }, now)).toEqual({
      ok: true,
      signup: { name: "Jamie Rivera", email: "jamie@example.com", businessType: "Massage or bodywork", joinedAt: "2026-12-02T15:00:00.000Z" },
    });
  });
  it("says what's missing in plain words", () => {
    expect(checkSignup({ ...good, name: " " }, now)).toEqual({ ok: false, error: "Enter your name." });
    expect(checkSignup({ ...good, email: "" }, now)).toEqual({ ok: false, error: "Enter your email address." });
    expect(checkSignup({ ...good, email: "jamie@" }, now)).toEqual({ ok: false, error: "Enter an email address like name@example.com." });
    expect(checkSignup({ ...good, businessType: "Bakery" }, now)).toEqual({ ok: false, error: "Choose your kind of business." });
    expect(checkSignup({ ...good, name: "x".repeat(101) }, now)).toMatchObject({ ok: false });
  });
  it("spots the hidden bot field", () => {
    expect(checkSignup({ ...good, website: "http://spam.example" }, now)).toEqual({ ok: "spam" });
  });
  it("has every business kind the form offers", () => {
    expect(BUSINESS_TYPES).toContain("Something else");
  });
});

describe("POST /api/early-list", () => {
  it("saves a sign-up once, even if sent twice", async () => {
    const kv = new MemoryKV();
    expect((await onRequestPost({ request: postJson(good), env: { EARLY_LIST: kv } })).status).toBe(200);
    const first = kv.data.get(signupKey("jamie@example.com"));
    await onRequestPost({ request: postJson({ ...good, name: "Someone Else" }), env: { EARLY_LIST: kv } });
    expect(kv.data.size).toBe(1);
    expect(kv.data.get(signupKey("jamie@example.com"))).toBe(first);
    expect(JSON.parse(first!)).toMatchObject({ name: "Jamie Rivera", businessType: "Massage or bodywork" });
  });
  it("returns the problem for the page to show", async () => {
    const res = await onRequestPost({ request: postJson({ ...good, email: "nope" }), env: { EARLY_LIST: new MemoryKV() } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Enter an email address like name@example.com." });
  });
  it("saves nothing from a bot but answers the same", async () => {
    const kv = new MemoryKV();
    const res = await onRequestPost({ request: postJson({ ...good, website: "x" }), env: { EARLY_LIST: kv } });
    expect(res.status).toBe(200);
    expect(kv.data.size).toBe(0);
  });
  it("works without script: a plain form post goes to the thank-you page", async () => {
    const kv = new MemoryKV();
    const body = new URLSearchParams(good).toString();
    const res = await onRequestPost({ request: post(body, "application/x-www-form-urlencoded"), env: { EARLY_LIST: kv } });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://nosasbusiness.com/thanks");
    expect(kv.data.size).toBe(1);
  });
  it("refuses oversized or broken requests", async () => {
    expect((await onRequestPost({ request: post("x".repeat(5000), "application/json"), env: {} })).status).toBe(413);
    expect((await onRequestPost({ request: post("{not json", "application/json"), env: {} })).status).toBe(400);
  });
  it("says so if the storage isn't connected yet", async () => {
    const res = await onRequestPost({ request: postJson(good), env: {} });
    expect(res.status).toBe(503);
  });
});

describe("the Worker", async () => {
  const worker = (await import("../src/worker.js")).default;
  const assets = { fetch: async (r: Request) => new Response(`asset ${new URL(r.url).pathname}`) };
  it("sends the early list form to the list and everything else to the pages", async () => {
    const kv = new MemoryKV();
    const res = await worker.fetch(postJson(good), { EARLY_LIST: kv, ASSETS: assets });
    expect(res.status).toBe(200);
    expect(kv.data.size).toBe(1);
    expect(await (await worker.fetch(new Request("https://nosasbusiness.com/privacy"), { ASSETS: assets })).text()).toBe("asset /privacy");
    expect((await worker.fetch(new Request("https://nosasbusiness.com/api/early-list"), { ASSETS: assets })).status).toBe(405);
  });
});
