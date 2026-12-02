/**
 * nosasbusiness.com as a Cloudflare Worker with static assets. The pages in
 * apps/site/public are served first; anything that isn't a file comes here.
 * Only the early list (POST /api/early-list) is handled; the rest is "not found".
 */
import { onRequestPost, type Env as ListEnv } from "../functions/api/early-list.js";

export interface Env extends ListEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/early-list") {
      if (request.method === "POST") return onRequestPost({ request, env });
      return new Response("Use the form on the home page.", { status: 405, headers: { allow: "POST" } });
    }
    return env.ASSETS.fetch(request);
  },
};
