# nosasbusiness.com

The public website for No SAS Business: a home page, a privacy page and a thank-you
page, plus one Cloudflare Pages Function that saves the early list. No build step.

- `public/`: the pages, styles, script and images (served as they are).
- `functions/api/early-list.ts`: `POST /api/early-list`, saves to the `EARLY_LIST` KV namespace.
- `src/early-list.ts`: the checks for a sign-up (tested in `test/`).
- Browser and accessibility tests: `apps/web/e2e/site.spec.ts`.

The early list holds only a name, an email and the kind of business. No health
information goes on this site.

## Put it online (Cloudflare Pages, free)

1. Cloudflare dashboard, **Workers & Pages**, **Create**, **Pages**, **Connect to Git**, choose
   `egassam/SAS-Business`.
2. Settings:
   - Production branch: `foundation`
   - Framework preset: None
   - Build command: `exit 0`
   - Build output directory: `public`
   - Root directory (under Advanced): `apps/site`
   - Environment variable: `SKIP_DEPENDENCY_INSTALL` = `1` (the site needs nothing installed)
3. **Save and Deploy**.
4. Make the early list's storage: **Storage & Databases**, **KV**, **Create**, name it `early-list`.
5. Connect it: your Pages project, **Settings**, **Bindings**, **Add**, **KV namespace**,
   variable name `EARLY_LIST`, namespace `early-list`. Save, then **Deployments**, **Retry deployment**
   on the latest one so the binding takes effect.
6. Your domain: the project, **Custom domains**, **Set up a custom domain**, `nosasbusiness.com`
   (and again for `www.nosasbusiness.com`).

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
