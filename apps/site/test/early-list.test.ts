import { describe, expect, it } from "vitest";
import { onRequestPost, type KV } from "../functions/api/early-list.js";
import { BUSINESS_TYPES, checkSignup, signupKey } from "../src/early-list.js";

const now = new Date("2026-12-02T15:00:00Z");
const good = { name: "Jamie Rivera", email: "Jamie@Example.com", businessType: "Massage or bodywork" };

class MemoryKV implements KV {
  data = new Map<string, string>();
  meta = new Map<string, unknown>();
  async get(k: string) { return this.data.get(k) ?? null; }
  async put(k: string, v: string, o?: { metadata?: unknown }) { this.data.set(k, v); if (o?.metadata) this.meta.set(k, o.metadata); }
  async list({ prefix, cursor, limit = 1000 }: { prefix: string; cursor?: string; limit?: number }) {
    const names = [...this.data.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const keys = names.slice(start, start + limit).map((name) => ({ name, metadata: this.meta.get(name) }));
    const done = start + limit >= names.length;
    return { keys, list_complete: done, cursor: done ? undefined : String(start + limit) };
  }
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

describe("the list for the app (GET /api/early-list/export)", async () => {
  const { exportList, sameSecret } = await import("../src/export.js");
  const KEY = "k".repeat(40);
  const get = (key?: string) => new Request("https://nosasbusiness.com/api/early-list/export", { headers: key ? { authorization: `Bearer ${key}` } : {} });
  it("gives every sign-up, newest first, only with the key", async () => {
    const kv = new MemoryKV();
    await onRequestPost({ request: postJson(good), env: { EARLY_LIST: kv } });
    await onRequestPost({ request: postJson({ ...good, email: "sam@example.com", name: "Sam Lee" }), env: { EARLY_LIST: kv } });
    // One saved before metadata was kept.
    kv.data.set("signup:old@example.com", JSON.stringify({ name: "Old One", email: "old@example.com", businessType: "Shop or retail", joinedAt: "2026-01-01T00:00:00.000Z" }));
    kv.data.set("signup:broken@example.com", "not json");
    const res = await exportList(get(KEY), { EARLY_LIST: kv, EARLY_LIST_KEY: KEY });
    expect(res.status).toBe(200);
    const { signups } = await res.json();
    expect(signups.map((s: { email: string }) => s.email).sort()).toEqual(["jamie@example.com", "old@example.com", "sam@example.com"]);
    expect(signups.at(-1).email).toBe("old@example.com");
    expect((await exportList(get("wrong"), { EARLY_LIST: kv, EARLY_LIST_KEY: KEY })).status).toBe(401);
    expect((await exportList(get(), { EARLY_LIST: kv, EARLY_LIST_KEY: KEY })).status).toBe(401);
    // No secret set (or a short one): not there at all.
    expect((await exportList(get(KEY), { EARLY_LIST: kv })).status).toBe(404);
    expect((await exportList(get("short"), { EARLY_LIST: kv, EARLY_LIST_KEY: "short" })).status).toBe(404);
  });
  it("reads past the first page", async () => {
    const kv = new MemoryKV();
    for (let i = 0; i < 1005; i++) await kv.put(`signup:p${i}@example.com`, "{}", { metadata: { name: `P ${i}`, email: `p${i}@example.com`, businessType: "Something else", joinedAt: "2026-12-02T00:00:00.000Z" } });
    expect((await (await exportList(get(KEY), { EARLY_LIST: kv, EARLY_LIST_KEY: KEY })).json()).signups).toHaveLength(1005);
  });
  it("compares keys fully", () => {
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
  });
  it("is reached through the Worker", async () => {
    const worker = (await import("../src/worker.js")).default;
    const res = await worker.fetch(get(KEY), { EARLY_LIST: new MemoryKV(), EARLY_LIST_KEY: KEY, ASSETS: { fetch: async () => new Response("asset") } });
    expect(await res.json()).toEqual({ signups: [] });
  });
});
