/**
 * nosasbusiness.com as a Cloudflare Worker with static assets. The pages in
 * apps/site/public are served first; anything that isn't a file comes here.
 * Only the early list is handled: POST /api/early-list (the form) and GET
 * /api/early-list/export (the list, for the app, with the secret key).
 */
import { onRequestPost, type Env as ListEnv } from "../functions/api/early-list.js";
import { exportList } from "./export.js";

export interface Env extends ListEnv {
  /** Worker secret: lets the No SAS Business app read the list (GET /api/early-list/export). */
  EARLY_LIST_KEY?: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/early-list/export" && request.method === "GET") return exportList(request, env);
    if (pathname === "/api/early-list") {
      if (request.method === "POST") return onRequestPost({ request, env });
      return new Response("Use the form on the home page.", { status: 405, headers: { allow: "POST" } });
    }
    return env.ASSETS.fetch(request);
  },
};
