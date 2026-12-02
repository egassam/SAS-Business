/**
 * POST /api/early-list (a Cloudflare Pages Function). Saves a sign-up to the
 * EARLY_LIST KV namespace, keyed by email. Works from the page's script (JSON) and
 * from a plain form post without script (form data, then a redirect to /thanks).
 */
import { LIMITS, checkSignup, signupKey } from "../../src/early-list.js";

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { metadata?: unknown }): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{ keys: Array<{ name: string; metadata?: unknown }>; list_complete: boolean; cursor?: string }>;
}
export interface Env {
  EARLY_LIST?: KV;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function onRequestPost({ request, env }: { request: Request; env: Env }): Promise<Response> {
  const isJson = (request.headers.get("content-type") ?? "").includes("application/json");
  const done = () => (isJson ? json(200, { ok: true }) : Response.redirect(new URL("/thanks", request.url).toString(), 303));
  const fail = (status: number, error: string) =>
    isJson ? json(status, { error }) : new Response(`${error} Go back and try again.`, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

  const raw = await request.text();
  if (raw.length > LIMITS.body) return fail(413, "That's more than the form sends.");
  let input: Record<string, unknown>;
  try {
    input = isJson ? (JSON.parse(raw) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(raw));
  } catch {
    return fail(400, "Something went wrong sending the form.");
  }
  if (!input || typeof input !== "object") return fail(400, "Something went wrong sending the form.");

  const result = checkSignup(input, new Date());
  if (result.ok === "spam") return done(); // look the same to a bot, save nothing
  if (result.ok === false) return fail(400, result.error);
  if (!env.EARLY_LIST) return fail(503, "The early list isn't open yet. Email us instead.");

  const key = signupKey(result.signup.email);
  // The sign-up is also kept as the key's metadata, so the list can be read in one go.
  if (!(await env.EARLY_LIST.get(key))) await env.EARLY_LIST.put(key, JSON.stringify(result.signup), { metadata: result.signup });
  return done();
}
