/**
 * GET /api/early-list/export: the whole early list, for the No SAS Business app's
 * Early list page. Only with the secret key (the Worker secret EARLY_LIST_KEY, sent as
 * "Authorization: Bearer <key>"). Without the secret set, it isn't there at all.
 */
import type { KV } from "../functions/api/early-list.js";
import type { Signup } from "./early-list.js";

export interface ExportEnv {
  EARLY_LIST?: KV;
  EARLY_LIST_KEY?: string;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/** Compares two strings in time that doesn't depend on where they differ. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const isSignup = (v: unknown): v is Signup =>
  !!v && typeof v === "object" && ["name", "email", "businessType", "joinedAt"].every((k) => typeof (v as Record<string, unknown>)[k] === "string");

export async function exportList(request: Request, env: ExportEnv): Promise<Response> {
  const expected = env.EARLY_LIST_KEY ?? "";
  if (expected.length < 32 || !env.EARLY_LIST) return json(404, { error: "Not found." });
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!sameSecret(given, expected)) return json(401, { error: "That key doesn't match the website's key." });
  const signups: Signup[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.EARLY_LIST.list({ prefix: "signup:", cursor, limit: 1000 });
    for (const k of page.keys) {
      if (isSignup(k.metadata)) signups.push(k.metadata);
      else {
        // Sign-ups saved before the metadata was added.
        const raw = await env.EARLY_LIST.get(k.name);
        try {
          const v: unknown = raw ? JSON.parse(raw) : null;
          if (isSignup(v)) signups.push(v);
        } catch {
          /* skip an entry that isn't a sign-up */
        }
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  signups.sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));
  return json(200, { signups });
}
