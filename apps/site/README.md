# nosasbusiness.com

The public website for No SAS Business: a home page, a privacy page and a thank-you
page, plus the early list. No build step. It runs as a Cloudflare Worker with static assets
(`wrangler.jsonc` at the repository root); `functions/` also works as a Pages Function.

- `public/`: the pages, styles, script and images (served as they are).
- `functions/api/early-list.ts`: `POST /api/early-list`, saves to the `EARLY_LIST` KV namespace.
- `src/early-list.ts`: the checks for a sign-up (tested in `test/`).
- Browser and accessibility tests: `apps/web/e2e/site.spec.ts`.

The early list holds only a name, an email and the kind of business. No health
information goes on this site.

## Put it online (Cloudflare Workers, free)

The site runs as the `sas-business` Worker, set up by `wrangler.jsonc` at the top of
the repository (pages from `apps/site/public`, the early list from `apps/site/src/worker.ts`).

1. Cloudflare dashboard, **Workers & Pages**, the `sas-business` Worker, **Settings**, **Build**:
   - Git repository: `egassam/SAS-Business`, branch `foundation`
   - Root directory: `/` (empty)
   - Build command: empty
   - Deploy command: `npx wrangler deploy`
2. **Deployments**, then retry the latest build (or push to `foundation`).
3. Your domain: the Worker, **Settings**, **Domains & Routes**, **Add**, **Custom domain**,
   `nosasbusiness.com` (and again for `www.nosasbusiness.com`).
4. The early list's storage: **Storage & Databases**, **KV**, **Create**, name it `early-list`,
   and copy its ID. Add it to `wrangler.jsonc` as
   `"kv_namespaces": [{ "binding": "EARLY_LIST", "id": "<the ID>" }]` and push. (A binding
   added only in the dashboard is replaced at the next deploy.) Until then the form says the
   early list isn't open yet and to email instead.

To see who joined: **Storage & Databases**, **KV**, `early-list`. Each entry is one email.

Every push to `foundation` updates the site on its own.

## Show up on Google

A new site isn't found by Google for days or weeks unless you tell it.

1. Go to search.google.com/search-console and sign in with the Gmail you want to manage it.
2. **Add property**, choose **Domain**, type `nosasbusiness.com`, **Continue**.
3. Choose **Start verification** with Cloudflare (Search Console offers it for Cloudflare domains), sign in to Cloudflare and **Authorize**. Otherwise copy the TXT record into Cloudflare, **DNS**, **Records**, **Add record** (type TXT, name `@`), then **Verify**.
4. In Search Console: **Sitemaps**, enter `sitemap.xml`, **Submit**.
5. **URL inspection**: paste `https://nosasbusiness.com/`, then **Request indexing**.

Bing (also used by DuckDuckGo and Yahoo): bing.com/webmasters, **Import from Google Search Console**.
