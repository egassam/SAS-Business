# bcswellnessmhk.com: BCS Wellness

Doug Sellers' practice website: one page (about, services, hours and location, gift
certificates, booking), phone first, light and dark, WCAG 2.2 AA (checked by
`apps/web/e2e/bcs-site.spec.ts`). Plain HTML and CSS in `public/`, no build step.

## Spots still to fill in

On the page they show with a yellow dashed box (class `fill` or `fill-block`), and in the
HTML each has a `<!-- FILL IN: … -->` note. When one is filled, remove its `fill` class.

1. **City:** done: Manhattan, Kansas (owner, 2026-12-07).
2. **About Doug:** done (owner, 2026-12-07): K-State Athletics, 52 countries, medalists, chronic conditions. Training or license can still be added (optional).
3. **Photo:** done: `public/doug.jpg` (from the owner, 2026-12-07; cropped, location data removed).
4. **Services:** done: from the app (owner, 2026-12-07). Keep them in step when prices change.
5. **Hours:** done: by appointment only.
6. **Location:** done: 923 Westport Place, Suite 210, Manhattan, KS 66502 (owner, 2026-12-07; ZIP to confirm), with a Get directions link. Parking note optional.
7. **Phone:** done: (785) 341-2331, call and text buttons (owner, 2026-12-07).
8. **Social links:** Facebook done (footer, owner 2026-12-07); Instagram and Google reviews if any.
9. **Search details:** add `telephone` and `address` to the JSON-LD in `<head>` once on the page.
10. **Booking:** "Email" for now. When the app is online (AWS), the Book buttons go to the online
    booking page, for example `https://app.bcswellnessmhk.com/book/<your page>`.

The logo (`public/logo.png`, `favicon.png`, `apple-touch-icon.png`) is the practice's own,
made from the image the owner sent on 2026-12-07.

## Publishing on Cloudflare (free)

1. The domain must use Cloudflare's name servers. If bcswellnessmhk.com is registered at
   Cloudflare, it already does. If not: Cloudflare dashboard, **Add a domain**, enter
   bcswellnessmhk.com, choose Free, then change the name servers at your registrar to the two
   Cloudflare shows (it can take a few hours).
2. **About Doug:** done (owner, 2026-12-07): K-State Athletics, 52 countries, medalists, chronic conditions. Training or license can still be added (optional).
   **root directory** `sites/bcswellnessmhk`, no build command. The Worker is named
   `bcs-wellness` (from `wrangler.jsonc`). Or from a computer: `cd sites/bcswellnessmhk && npx wrangler deploy`.
3. In the Worker: **Settings, Domains & Routes, Add, Custom domain**: `bcswellnessmhk.com`, then
   again for `www.bcswellnessmhk.com`.
4. Open https://bcswellnessmhk.com to check. Each push to `foundation` publishes again.
5. Optional: Google Search Console (Domain property, DNS record in Cloudflare), then submit
   `https://bcswellnessmhk.com/sitemap.xml`; and a Google Business Profile with the website link.
