# bcswellnessmhk.com: BCS Wellness

Doug Sellers' practice website (owner, 2026-12-08: a landing page with the important things,
the rest on their own pages): `index.html` (home: Book online, gift certificates, prices, visiting),
`about.html` (`/about`, Doug's bio), `services.html` (`/services`) and `contact.html` (`/contact`,
hours, location, text and email). Cloudflare serves `/about` from `about.html`. Phone first, light and dark, WCAG 2.2 AA (checked by
`apps/web/e2e/bcs-site.spec.ts`). Plain HTML and CSS in `public/`, no build step.

## Spots still to fill in

On the page they show with a yellow dashed box (class `fill` or `fill-block`), and in the
HTML each has a `<!-- FILL IN: … -->` note. When one is filled, remove its `fill` class.

1. **City:** done: Manhattan, Kansas (owner, 2026-12-07).
2. **About Doug:** done (owner, 2026-12-07): K-State Athletics, 52 countries, medalists, chronic conditions. Training or license can still be added (optional).
3. **Photo:** done: `public/doug.jpg` (from the owner, 2026-12-07; cropped, location data removed).
4. **Services:** done: from the app (owner, 2026-12-07). Keep them in step when prices change.
5. **Hours:** done: by appointment only.
6. **Location:** done: 923 Westport Place, Suite 210, Manhattan, KS 66502 (owner, 2026-12-07; ZIP confirmed), with a Get directions link. Parking note optional.
7. **Phone:** done: (785) 341-2331, text only (see 12).
8. **Social links:** Facebook done (footer, owner 2026-12-07); Instagram and Google reviews if any.
9. **Search details:** done: email, phone, address and Facebook are in the JSON-LD in `<head>`.
10. **Booking and gift certificates:** done (owner, 2026-12-08): the Book online buttons go to
    `https://app.nosasbusiness.com/book/bcs-wellness` and the gift certificate buttons to
    `https://app.nosasbusiness.com/gift/bcs-wellness` (the app's booking page name). Call, text and
    email stay as other ways to book.
12. **Phone:** texts only (owner, 2026-12-08: "I only accept text"): no call buttons or `tel:` links, and no
    phone number in the search details, so search results don't offer to call.
13. **Cancellation policy:** on the home and contact pages (owner, 2026-12-09). `public/policy.js` fills it in
    from the app (`https://app.nosasbusiness.com/api/book/bcs-wellness/policy`), so it always matches
    Payments → Cancellation policy and fees in No SAS Business. The words in the HTML show if the app can't be reached.
14. **No Cloudflare changes to the pages** (owner, 2026-12-10: Web Analytics off): `_headers` sends
    `Cache-Control: … no-transform`, so Cloudflare doesn't insert its analytics script (which the site's
    security rules blocked anyway). Always Use HTTPS is on for the zone (http:// goes to https://).
15. **No health details by email** (owner, 2026-12-10, following HIPAA as a practice): every page's footer, the
    contact page and the home page's Questions line say "Please don't send health details by email. Doug will
    ask about them at your visit." (free Gmail signs no BAA).
11. **Services:** sports contract massage removed (owner, 2026-12-08); only Massage (30, 60, 90 minutes).

The logo (`public/logo.png`, `favicon.png`, `apple-touch-icon.png`) is the practice's own,
made from the image the owner sent on 2026-12-07.

## Publishing on Cloudflare (free)

Set up on 2026-12-07: the zone bcswellnessmhk.com is on the Cloudflare account (Free plan;
name servers `tricia.ns.cloudflare.com` and `vern.ns.cloudflare.com`, to be set at Joker.com,
where the domain is registered). The Worker `bcs-wellness` is connected to this repository
(branch `foundation`, root directory `/sites/bcswellnessmhk`, no build command, deploy
`npx wrangler deploy`, builds only when this folder changes). Custom domains
`bcswellnessmhk.com` and `www.bcswellnessmhk.com` are in `wrangler.jsonc`. It also has a
workers.dev address (Worker, Settings, Domains & Routes).

To change the site: edit `public/`, push to `foundation`; Cloudflare publishes it in about a minute.

Optional: Google Search Console (Domain property, DNS record in Cloudflare), then submit
`https://bcswellnessmhk.com/sitemap.xml`; and a Google Business Profile with the website link.
