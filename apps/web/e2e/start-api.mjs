// Starts the API against a fresh, throwaway database for browser tests. Fake data only.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { SMTPServer } from "smtp-server";

// A local test mail server: every email it receives is saved to e2e/.mail as a file.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
rmSync(mailDir, { recursive: true, force: true });
mkdirSync(mailDir, { recursive: true });
let mailCount = 0;
const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  onAuth: (_a, _s, cb) => cb(null, { user: "test" }),
  onData(stream, session, cb) {
    let raw = "";
    stream.on("data", (c) => (raw += c.toString()));
    stream.on("end", () => {
      const to = session.envelope.rcptTo.map((r) => r.address).join(",");
      writeFileSync(`${mailDir}/${++mailCount}.eml`, `X-Test-To: ${to}\n${raw}`);
      cb();
    });
  },
});
smtp.listen(2526, "127.0.0.1");

// A stand-in for the No SAS Business website's early list (fake people). A test tells it
// which key to accept by posting the key to /__key (each test its own key).
const siteKeys = new Set(); // one per test run side by side
createServer((req, res) => {
  if (req.method === "POST" && req.url === "/__key") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      siteKeys.add(body);
      res.writeHead(204).end();
    });
    return;
  }
  if (req.url !== "/api/early-list/export") return res.writeHead(404).end();
  if (![...siteKeys].some((k) => req.headers.authorization === `Bearer ${k}`)) return res.writeHead(401).end();
  res.writeHead(200, { "content-type": "application/json" }).end(
    JSON.stringify({
      signups: [
        { name: "Sam Lee", email: "sam@example.com", businessType: "Shop or retail", joinedAt: "2026-12-02T15:00:00.000Z" },
        { name: "Jamie Rivera", email: "jamie@example.com", businessType: "Massage or bodywork", joinedAt: "2026-12-01T15:00:00.000Z" },
      ],
    }),
  );
}).listen(3198, "127.0.0.1");

// A software company's Stripe account, for the Software subscriptions screen (fake companies and people).
const swDay = 86400;
const swAgo = (n) => Math.floor(Date.now() / 1000) - n * swDay;
const swPrice = (amount, interval) => ({ id: `price_${interval}_${amount}`, unit_amount: amount, product: "prod_app", recurring: { interval, interval_count: 1 } });
const swInvoice = (id, customer, sub, status, cents, created, days, state) => ({
  id, customer, status, created, subtotal: cents, total: cents, total_excluding_tax: cents, amount_paid: status === "paid" ? cents : 0, total_taxes: [], attempted: true,
  status_transitions: { paid_at: status === "paid" ? created : null }, parent: { subscription_details: { subscription: sub } },
  lines: { data: [{ period: { start: created, end: created + days * swDay } }] }, customer_address: { country: "US", state },
});
const SOFTWARE = {
  "/v1/products": () => [{ id: "prod_app", name: "Studio App" }],
  "/v1/customers": () => [
    { id: "cus_sw_1", name: "Riverside Yoga", email: "hello@riverside.example", created: swAgo(120), address: { country: "US", state: "KS" } },
    { id: "cus_sw_2", name: "Lone Star Fitness", email: "team@lonestar.example", created: swAgo(60), address: { country: "US", state: "TX" } },
    { id: "cus_sw_3", name: "Bay Pilates", email: "bay@pilates.example", created: swAgo(10), address: { country: "US", state: "CA" } },
  ],
  "/v1/subscriptions": () => [
    { id: "sub_sw_1", customer: "cus_sw_1", status: "active", created: swAgo(120), start_date: swAgo(120), trial_end: null, ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: swPrice(4900, "month"), current_period_end: swAgo(-20) }] } },
    { id: "sub_sw_2", customer: "cus_sw_2", status: "past_due", created: swAgo(60), start_date: swAgo(60), trial_end: null, ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: swPrice(58800, "year"), current_period_end: swAgo(-300) }] } },
    { id: "sub_sw_3", customer: "cus_sw_3", status: "trialing", created: swAgo(10), start_date: swAgo(10), trial_end: swAgo(-20), ended_at: null, cancel_at_period_end: false, items: { data: [{ quantity: 1, price: swPrice(4900, "month"), current_period_end: swAgo(-20) }] } },
  ],
  "/v1/invoices": () => [
    swInvoice("in_sw_1", "cus_sw_1", "sub_sw_1", "paid", 4900, swAgo(5), 30, "KS"),
    swInvoice("in_sw_2", "cus_sw_1", "sub_sw_1", "paid", 4900, swAgo(35), 30, "KS"),
    swInvoice("in_sw_3", "cus_sw_2", "sub_sw_2", "paid", 58800, swAgo(60), 365, "TX"),
    swInvoice("in_sw_4", "cus_sw_2", "sub_sw_2", "open", 4900, swAgo(2), 30, "TX"),
  ],
  "/v1/balance_transactions": () => [{ id: "txn_sw_1", type: "charge", amount: 4900, fee: 172, created: swAgo(5), reporting_category: "charge" }],
};

// A stand-in for Stripe's API (fake keys and cards only). Card type comes from the fake token's name.
const intents = new Map();
const byKey = new Map();
createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const send = (status, json) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (req.headers.authorization !== "Bearer sk_test_e2e") return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
    const token = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
    // A bank account (ACH) by the token's name: it clears days later (owner, 2026-12-22).
    if (req.method === "GET" && token && token.includes("bank")) return send(200, { id: token, payment_method_preview: { type: "us_bank_account" } });
    if (req.method === "GET" && token) return send(200, { id: token, payment_method_preview: { type: "card", card: { funding: token.includes("debit") ? "debit" : "credit" } } });
    // Memberships: a customer to keep a saved card on, the saved card itself, and saving a card without a charge.
    if (req.method === "POST" && url.pathname === "/v1/customers") {
      const key = req.headers["idempotency-key"];
      if (key && byKey.has(key)) return send(200, byKey.get(key));
      const c = { id: `cus_e2e_${byKey.size + 1}` };
      if (key) byKey.set(key, c);
      return send(200, c);
    }
    const pm = url.pathname.match(/^\/v1\/payment_methods\/(pm_\w+)$/)?.[1];
    if (req.method === "GET" && pm) return send(200, { id: pm, card: { brand: "visa", last4: "4242", funding: "credit" } });
    if (req.method === "POST" && url.pathname === "/v1/setup_intents") {
      const form = new URLSearchParams(body);
      const key = req.headers["idempotency-key"];
      if (key && byKey.has(key)) return send(200, byKey.get(key));
      const t = form.get("confirmation_token");
      const si = { id: `seti_e2e_${intents.size + 1}`, status: "succeeded", client_secret: "seti_secret_x", payment_method: `pm_${t.replace(/^ctoken_/, "")}` };
      intents.set(si.id, si);
      if (key) byKey.set(key, si);
      return send(200, si);
    }
    if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
      const form = new URLSearchParams(body);
      const key = req.headers["idempotency-key"];
      if (key && byKey.has(key)) return send(200, byKey.get(key));
      const t = form.get("confirmation_token") ?? "";
      if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
      const id = `pi_e2e_${intents.size + 1}`;
      const pi = {
        id, status: t.includes("3ds") ? "requires_action" : t.includes("bank") ? "processing" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x`, metadata: { order: form.get("metadata[order]") },
        payment_method: form.get("payment_method") ?? `pm_${t.replace(/^ctoken_/, "")}`,
      };
      intents.set(id, pi);
      if (key) byKey.set(key, pi);
      return send(200, pi);
    }
    if (req.method === "POST" && url.pathname === "/v1/refunds") {
      const pi = intents.get(new URLSearchParams(body).get("payment_intent"));
      if (!pi) return send(404, { error: { type: "invalid_request_error", message: "No such payment_intent" } });
      return send(200, { id: `re_${pi.id}`, status: "succeeded", amount: pi.amount });
    }
    const id = url.pathname.match(/^\/v1\/payment_intents\/(pi_e2e_\d+)$/)?.[1];
    if (req.method === "GET" && id && intents.has(id)) {
      const pi = intents.get(id);
      if (pi.status === "requires_action") pi.status = "succeeded"; // the buyer passed the bank's check
      return send(200, pi);
    }
    // Software companies: a fake company's subscribers (fake businesses and people), read only.
    if (req.method === "GET" && SOFTWARE[url.pathname]) return send(200, { data: SOFTWARE[url.pathname](), has_more: false });
    send(404, { error: { type: "invalid_request_error", message: "No such object" } });
  });
}).listen(3197, "127.0.0.1");

// A stand-in for Kisi (smart locks): key "kisi_e2e_key_123" sees one door; each unlock is counted.
let kisiUnlocks = 0;
createServer((req, res) => {
  const send = (status, json) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
  req.resume();
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/unlocks") return send(200, { count: kisiUnlocks });
    if (req.headers.authorization !== "KISI-LOGIN kisi_e2e_key_123") return send(401, { message: "Unauthorized" });
    if (req.method === "GET" && url.pathname === "/locks") return send(200, [{ id: 501, name: "Front door" }]);
    if (req.method === "POST" && /^\/locks\/\w+\/unlock$/.test(url.pathname)) {
      kisiUnlocks++;
      return send(200, { message: "Unlocked!" });
    }
    send(404, { message: "Not found" });
  });
}).listen(3196, "127.0.0.1");

// A stand-in for Plaid (live bank connection): client "plaid_e2e_client" with secret "plaid_e2e_secret". Every
// connection has a fake checking account and a fake card, with one line each; later reads bring nothing new.
createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const send = (status, json) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    const body = JSON.parse(raw || "{}");
    if (body.client_id !== "plaid_e2e_client" || body.secret !== "plaid_e2e_secret") return send(400, { error_code: "INVALID_API_KEYS", error_message: "invalid client_id or secret provided" });
    const day = new Date().toISOString().slice(0, 10);
    switch (req.url) {
      case "/institutions/get":
        return send(200, { institutions: [] });
      case "/link/token/create":
        return send(200, { link_token: "link-sandbox-e2e" });
      case "/item/public_token/exchange":
        return send(200, { access_token: `access-sandbox-${Math.random().toString(36).slice(2)}`, item_id: `item-${Math.random().toString(36).slice(2)}` });
      case "/accounts/get":
        return send(200, { accounts: [{ account_id: "e2e-checking", name: "Fake Checking", mask: "1111", type: "depository" }, { account_id: "e2e-card", name: "Fake Card", mask: "2222", type: "credit" }] });
      case "/transactions/sync":
        return send(200, {
          added: body.cursor
            ? []
            : [
                { transaction_id: `t-in-${body.access_token}`, account_id: "e2e-checking", amount: -150, date: day, name: "FAKE MOBILE DEPOSIT", merchant_name: null, pending: false, iso_currency_code: "USD" },
                { transaction_id: `t-card-${body.access_token}`, account_id: "e2e-card", amount: 42.5, date: day, name: "FAKE OFFICE STORE", merchant_name: "Fake Office Store", pending: false, iso_currency_code: "USD" },
              ],
          modified: [],
          removed: [],
          next_cursor: "c1",
          has_more: false,
        });
      case "/item/remove":
        return send(200, {});
    }
    send(404, { error_code: "NOT_FOUND", error_message: "not found" });
  });
}).listen(3195, "127.0.0.1");

// A stand-in for Meta (Facebook and Instagram). Its sign-in window sends the person straight back as if they
// signed in; they manage two fake Pages. Posting fetches the picture from the app's link, the way Meta does,
// and fails for a caption with "#fail-instagram" on Instagram (to show Failed and Try again). Fake data only.
const failedOnce = new Set();
let lastFeedLink = null;
const metaFake = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const url = new URL(req.url, "http://x");
    const p = req.method === "GET" ? url.searchParams : new URLSearchParams(raw);
    const send = (status, json) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (url.pathname === "/dialog/oauth") {
      const back = new URL(p.get("redirect_uri"));
      back.searchParams.set("code", "e2e-code");
      back.searchParams.set("state", p.get("state"));
      return res.writeHead(302, { location: back.toString() }).end();
    }
    if (url.pathname === "/oauth/access_token") {
      if (p.get("client_id") !== "1234567890" || p.get("client_secret") !== "metae2esecret") return send(400, { error: { message: "Error validating client secret.", code: 1 } });
      return send(200, { access_token: p.get("grant_type") === "client_credentials" ? "app-token" : "user-token" });
    }
    if (url.pathname === "/me/accounts") {
      return send(200, {
        data: [
          { id: "page-1", name: "Healing Hands Massage", access_token: "page-token-1", instagram_business_account: { id: "ig-1", username: "healinghands" } },
          { id: "page-2", name: "Fake Other Page", access_token: "page-token-2" },
        ],
      });
    }
    const picture = async (u) => {
      const r = await fetch(u).catch(() => null);
      const body = r ? Buffer.from(await r.arrayBuffer().catch(() => new ArrayBuffer(0))) : null;
      return !!r && r.ok && r.headers.get("content-type") === "image/jpeg" && !!body && body[0] === 0xff && body[1] === 0xd8;
    };
    if (/\/photos$/.test(url.pathname)) return (await picture(p.get("url"))) ? send(200, { id: "photo-1", post_id: `page_${Date.now()}` }) : send(400, { error: { message: "Couldn't fetch the picture.", code: 324 } });
    if (url.pathname === "/__last-feed-link") return send(200, { link: lastFeedLink });
    if (/\/feed$/.test(url.pathname)) {
      // A link post: read the card's page as Facebook does, and its picture.
      const link = p.get("link");
      if (link) {
        const r = await fetch(link, { headers: { "user-agent": "facebookexternalhit/1.1" }, redirect: "manual" }).catch(() => null);
        const html = r && r.ok ? await r.text() : "";
        const img = /property="og:image" content="([^"]+)"/.exec(html)?.[1];
        if (!img || !(await picture(img))) return send(400, { error: { message: "Couldn't read the link.", code: 100 } });
        lastFeedLink = link;
      }
      return send(200, { id: `page_${Date.now()}` });
    }
    if (/\/media$/.test(url.pathname)) {
      const caption = p.get("caption") ?? "";
      if (caption.includes("#fail-instagram") && !failedOnce.has(caption)) {
        failedOnce.add(caption);
        return send(400, { error: { message: "The media could not be fetched.", code: 9004 } });
      }
      return (await picture(p.get("image_url"))) ? send(200, { id: "container-1" }) : send(400, { error: { message: "Couldn't fetch the picture.", code: 9004 } });
    }
    if (url.pathname === "/container-1") return send(200, { status_code: "FINISHED" });
    if (/\/media_publish$/.test(url.pathname)) return send(200, { id: `ig-${Date.now()}` });
    send(404, { error: { message: "Unknown path", code: 803 } });
  });
});
// Connections the API reuses stay open (Node's 5 seconds can close one just as it's reused).
metaFake.keepAliveTimeout = 120_000;
metaFake.listen(3194, "127.0.0.1");

const admin = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
const name = "sas_business_e2e";
const client = new pg.Client({ connectionString: admin });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
await client.query(`CREATE DATABASE ${name}`);
await client.end();
const url = new URL(admin);
url.pathname = `/${name}`;

// Workout videos (made-up ones), gone when the tests end.
const videoDir = mkdtempSync(path.join(tmpdir(), "sas-e2e-videos-"));
process.on("exit", () => rmSync(videoDir, { recursive: true, force: true }));

const child = spawn("pnpm", ["--filter", "@sas/api", "start"], {
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: "test", DATABASE_URL: url.toString(), DATA_KEY: randomBytes(32).toString("base64"), PORT: "3101", AUTH_RATE_LIMIT_PER_MINUTE: "1000", RATE_LIMIT_PER_MINUTE: "100000", INTAKE_SUBMIT_RATE_LIMIT_PER_MINUTE: "1000", BOOKING_RATE_LIMIT_PER_MINUTE: "1000", REMINDER_INTERVAL_SECONDS: "2", EARLY_LIST_URL: "http://127.0.0.1:3198", SYSTEM_SMTP_URL: "smtp://127.0.0.1:2526", SYSTEM_MAIL_FROM: "codes@example.com", STRIPE_API_BASE: "http://127.0.0.1:3197", KISI_API_BASE: "http://127.0.0.1:3196", PLAID_API_BASE: "http://127.0.0.1:3195", META_API_BASE: "http://127.0.0.1:3194", SMS_PROVIDER: "mock", VIDEO_DIR: videoDir },
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
child.on("exit", (code) => process.exit(code ?? 0));
