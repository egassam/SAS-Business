import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { TextingAdmin } from "../components/TextingAdmin";
import { HipaaAgreementAdmin } from "../components/HipaaAgreementAdmin";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { dayIn, shortDate } from "../lib/dates";
import { plan, type AdminView } from "../lib/plan";
import { bankLink, type BankLinkAdmin } from "../lib/bank-link";
import { social } from "../lib/social";
import { rememberBusiness, useCurrentBusiness } from "../lib/business";
import { practice, type PracticeInfo } from "../lib/practice";

const STATUS: Record<AdminView["businesses"][number]["status"], string> = {
  none: "Free trial",
  active: "Subscribed",
  past_due: "Payment failed",
  canceled: "Canceled",
  comped: "Never billed",
  practice: "Practice business (fake data, never billed)",
};

/** For the No SAS Business admin only: its own Stripe account, the prices, and every business's plan. */
export function PlatformAdmin() {
  const { business } = useCurrentBusiness();
  const [v, setV] = useState<AdminView | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [pk, setPk] = useState("");
  const [sk, setSk] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    plan.admin().then(setV).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError && e.status === 403 ? "Only the No SAS Business admin can open this page." : e instanceof ApiError ? e.message : "Could not load." }));
  }, []);
  useEffect(load, [load]);

  async function connect(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      await plan.connect(pk.trim(), sk.trim());
      setSk("");
      setMessage({ kind: "success", text: "No SAS Business's Stripe account is connected, and the plan's prices are set up in it." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not connect." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack admin-page" style={{ maxWidth: "48rem" }}>
      <PageTitle sub="Only you can see this page">No SAS Business admin</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {v && (
        <>
          <OwnBusiness v={v} onError={(text) => setMessage({ kind: "error", text })} />
        </>
      )}
      {/* Once No SAS Business has its own business, the rest of this page is only there (owner, 2026-12-18). */}
      {v && (!v.platformBusiness?.member || v.platformBusiness.id === business?.id) && (
        <>
          <form className="card stack" onSubmit={connect} noValidate aria-labelledby="platform-stripe">
            <h2 id="platform-stripe">No SAS Business's Stripe account</h2>
            <p className="hint" style={{ margin: 0 }}>
              Subscriptions are paid into No SAS Business's own Stripe account, kept apart from BCS Wellness's. Use the keys from that account (Developers, then API keys).
            </p>
            {v.stripe.connected && (
              <p style={{ margin: 0 }}>
                Connected ({v.stripe.live ? "live keys: real payments" : "test keys: no real money"}), publishable key {v.stripe.publishableKey.slice(0, 12)}…
              </p>
            )}
            <Field label="Publishable key" hint="Starts with pk_live_ or pk_test_" autoComplete="off" value={pk} onChange={(e) => setPk(e.target.value)} />
            <Field label="Secret key" hint="Starts with sk_live_ or sk_test_. Stored encrypted; never shown again." type="password" autoComplete="off" value={sk} onChange={(e) => setSk(e.target.value)} />
            <button className="btn" type="submit" disabled={busy || !pk || !sk}>
              {busy ? "Checking with Stripe…" : v.stripe.connected ? "Replace keys" : "Connect"}
            </button>
          </form>

          <HipaaAgreementAdmin contact={v.contact} />

          <TextingAdmin />

          <section className="card stack" aria-labelledby="platform-tax">
            <h2 id="platform-tax">Sales tax on subscriptions</h2>
            {v.salesTax ? (
              <p style={{ margin: 0 }}>
                On. Stripe adds sales tax on top of the price in the states you've registered in, from each business's billing address. Businesses that were already subscribed get it from their
                next bill, and their owners are emailed first.
              </p>
            ) : (
              <p style={{ margin: 0 }}>Off. Subscriptions are charged with no sales tax.</p>
            )}
            <p className="hint" style={{ margin: 0 }}>
              {v.salesTax
                ? "To collect in another state: register with that state first, then add the registration in Stripe (Tax, then Registrations). Stripe tells you when you're close to needing one."
                : "To turn it on: in No SAS Business's Stripe account open Tax, set it up with your business address, and add the states you're registered in (Tax, then Registrations). Then open this page again."}
            </p>
          </section>

          <BankLinkSettings />

          <SocialSettings />
          <PracticeSettings />

          <section className="card stack" aria-labelledby="platform-prices">
            <h2 id="platform-prices">Prices</h2>
            <p className="hint" style={{ margin: 0 }}>Each month, 1 location:</p>
            <dl className="totals">
              <dt>Solo (1 person)</dt>
              <dd>{formatCents(v.prices.soloCents)}</dd>
              <dt>Team (up to {v.prices.teamUsers} people)</dt>
              <dd>{formatCents(v.prices.teamCents)}</dd>
            </dl>
            <p className="hint" style={{ margin: 0 }}>Added each month:</p>
            <dl className="totals">
              <dt>Each {v.prices.tierUsers} more people</dt>
              <dd>+{formatCents(v.prices.userTierCents)}</dd>
              <dt>Each extra location</dt>
              <dd>+{formatCents(v.prices.extraLocationCents)}</dd>
              <dt>Each connected bank account past {v.prices.bankLinkAccounts}</dt>
              <dd>+{formatCents(v.prices.bankLinkExtraCents)}</dd>
            </dl>
            <dl className="totals">
              <dt>Paying for the year up front</dt>
              <dd>{v.prices.yearPaidMonths} months' price</dd>
              <dt>Texting, once to set up</dt>
              <dd>{formatCents(v.prices.textingSetupCents)}</dd>
              <dt>Texting, each month with {v.prices.textingIncluded} texts</dt>
              <dd>+{formatCents(v.prices.textingCents)}</dd>
              <dt>Each text past {v.prices.textingIncluded}, if the business chose it</dt>
              <dd>{v.prices.textingExtraCents} cents</dd>
              <dt>Accountants</dt>
              <dd>Free</dd>
            </dl>
            <dl className="totals">
              <dt>Free trial</dt>
              <dd>{v.prices.trialDays} days</dd>
              <dt>Time to fix a failed card before read-only</dt>
              <dd>{v.prices.graceDays} days</dd>
            </dl>
            <p className="hint" style={{ margin: 0 }}>
              {v.prices.placeholder ? "Placeholders: tell Claude your real prices and they're changed in one place. " : ""}
              A price change applies to new subscriptions, and to parts newly added to running ones. Businesses already subscribed keep what they pay until they're moved (the terms promise 30 days' notice first).
            </p>
          </section>

          <section className="stack" aria-labelledby="platform-businesses">
            <h2 id="platform-businesses">Businesses ({v.businesses.length})</h2>
            <ul className="visit-list">
              {v.businesses.map((b) => (
                <li key={b.id} className="card">
                  <p style={{ margin: 0 }}>
                    <strong>{b.name}</strong>
                    {b.platform ? " (No SAS Business's own)" : ""}
                  </p>
                  <p style={{ margin: "0.25rem 0 0" }}>
                    {STATUS[b.status]}
                    {b.status === "none" && (b.access.readOnly ? ": ended, so it's read-only" : `: ${b.access.daysLeft} ${b.access.daysLeft === 1 ? "day" : "days"} left`)}
                    {b.access.readOnly && b.status !== "none" ? ", so it's read-only" : ""}
                  </p>
                  <p className="hint" style={{ margin: "0.25rem 0 0" }}>
                    {b.planName === "solo" ? "Solo" : "Team"}, {b.users} {b.users === 1 ? "person" : "people"}
                    {b.status === "comped" || b.status === "practice"
                      ? ""
                      : b.status === "none"
                        ? ` · will pay ${formatCents(b.monthlyCents)} a month, or less paying for the year`
                        : ` · pays ${formatCents(b.monthlyCents)} a month${b.term === "yearly" ? ", paid for the year" : ""}`}
                    {` · joined ${shortDate(dayIn(b.createdAt))}`}
                  </p>
                  {b.taxAddressNeeded && <p className="hint" style={{ margin: "0.25rem 0 0" }}>No billing address in Stripe yet, so no sales tax is added. Their Your plan page asks for it.</p>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

/**
 * No SAS Business's own business (owner, 2026-12-18: "I need to get my two different businesses separated"):
 * this page, the early list, software subscriptions and its own books, apart from BCS Wellness.
 */
function OwnBusiness({ v, onError }: { v: AdminView; onError: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const { business } = useCurrentBusiness();
  const pb = v.platformBusiness;
  function open(id: string) {
    rememberBusiness(id);
    window.location.assign("/admin");
  }
  async function make() {
    setBusy(true);
    try {
      open((await plan.makePlatformBusiness()).id);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Could not make it.");
      setBusy(false);
    }
  }
  if (pb && business?.id === pb.id) return null;
  return (
    <section className="card stack" aria-labelledby="platform-own">
      <h2 id="platform-own">No SAS Business&rsquo;s own business</h2>
      {pb ? (
        <>
          <p style={{ margin: 0 }}>This page, the Early list, Software subscriptions and No SAS Business&rsquo;s books are in No SAS Business&rsquo;s own business.</p>
          {pb.member ? (
            <button type="button" className="btn" onClick={() => open(pb.id)}>
              Open No SAS Business
            </button>
          ) : (
            <p className="hint" style={{ margin: 0 }}>You&rsquo;re not in it. Ask its owner to invite you from its Team screen.</p>
          )}
        </>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            Keep No SAS Business apart from {business?.name ?? "your practice"}: make its own business (a software company, never billed, with you as the owner). This page, the Early list, Software subscriptions and
            No SAS Business&rsquo;s own books move there and leave {business?.name ?? "this business"}. It starts empty; switch between the two from the business name at the top.
          </p>
          <button type="button" className="btn" onClick={make} disabled={busy}>
            {busy ? "Making it…" : "Make No SAS Business's own business"}
          </button>
        </>
      )}
    </section>
  );
}

/** Which bank partner businesses connect their banks with, and Plaid's keys. */
function BankLinkSettings() {
  const [v, setV] = useState<BankLinkAdmin | null>(null);
  const [provider, setProvider] = useState<"plaid" | "stripe" | "">("");
  const [env, setEnv] = useState<"sandbox" | "production">("sandbox");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => {
    bankLink
      .admin()
      .then((a) => {
        setV(a);
        setProvider(a.provider ?? "");
        setEnv(a.plaid.env);
        setClientId(a.plaid.clientId);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, []);
  useEffect(load, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      await bankLink.saveAdmin({ provider: provider || null, plaidEnv: env, plaidClientId: clientId.trim(), plaidSecret: secret.trim() });
      setSecret("");
      setMessage({ kind: "success", text: provider ? "Saved. Businesses can connect their banks." : "Saved. The live bank connection is off." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  if (!v) return message ? <Alert kind={message.kind}>{message.text}</Alert> : null;
  const counts = Object.entries(v.connections).map(([p, n]) => `${n} with ${p === "plaid" ? "Plaid" : "Stripe"}`);
  return (
    <form className="card stack" onSubmit={save} noValidate aria-labelledby="platform-bank-link">
      <h2 id="platform-bank-link">Live bank connection</h2>
      <p className="hint" style={{ margin: 0 }}>
        The bank partner businesses connect with. Only businesses where HIPAA doesn&rsquo;t apply can connect. {counts.length ? `Connected now: ${counts.join(", ")}.` : "No banks connected yet."}
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend>Bank partner</legend>
        {(
          [
            ["", "Off"],
            ["plaid", "Plaid"],
            ["stripe", `Stripe Financial Connections${v.stripeReady ? "" : " (connect Stripe above first)"}`],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="choice">
            <input type="radio" name="bank-provider" value={value} checked={provider === value} onChange={() => setProvider(value)} disabled={value === "stripe" && !v.stripeReady} />
            {text}
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="plaid-env">Plaid environment</label>
        <select id="plaid-env" value={env} onChange={(e) => setEnv(e.target.value as "sandbox" | "production")}>
          <option value="sandbox">Sandbox (fake banks, for trying it)</option>
          <option value="production">Production (real banks)</option>
        </select>
      </div>
      <Field label="Plaid client ID" autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} />
      <Field
        label="Plaid secret"
        hint={v.plaid.connected ? "Saved. Leave empty to keep it. Stored encrypted; never shown again." : "From Plaid's dashboard (Developers, then Keys). Stored encrypted; never shown again."}
        type="password"
        autoComplete="off"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      <button className="btn" type="submit" disabled={busy}>
        {busy ? "Checking…" : "Save"}
      </button>
    </form>
  );
}

/** No SAS Business's Meta app (one for every business): its App ID and App Secret. */
function SocialSettings() {
  const [v, setV] = useState<{ appId: string; secretSaved: boolean; ready: boolean; connected: number } | null>(null);
  const [appId, setAppId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => {
    social
      .adminGet()
      .then((a) => {
        setV(a);
        setAppId(a.appId);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, []);
  useEffect(load, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      await social.adminSave({ appId: appId.trim(), appSecret: secret.trim() });
      setSecret("");
      setMessage({ kind: "success", text: appId.trim() ? "Saved. Businesses can connect Facebook and Instagram." : "Saved. Posting to Facebook and Instagram is off." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  if (!v) return message ? <Alert kind={message.kind}>{message.text}</Alert> : null;
  return (
    <form className="card stack" onSubmit={save} noValidate aria-labelledby="platform-social">
      <h2 id="platform-social">Facebook and Instagram posting</h2>
      <p className="hint" style={{ margin: 0 }}>
        SAS Business&rsquo;s own Meta app, from developers.facebook.com (App settings, Basic). Each business then connects its own Page with one button; they never
        need keys. Real posting for other businesses works after Meta approves the app. {v.connected ? `Connected now: ${v.connected}.` : "No businesses connected yet."}
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <Field label="App ID" inputMode="numeric" autoComplete="off" value={appId} onChange={(e) => setAppId(e.target.value)} hint="Leave empty to turn posting off." />
      <Field
        label="App Secret"
        hint={v.secretSaved ? "Saved. Leave empty to keep it. Stored encrypted; never shown again." : "Stored encrypted; never shown again."}
        type="password"
        autoComplete="off"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      <button className="btn" type="submit" disabled={busy}>
        {busy ? "Checking with Meta…" : "Save"}
      </button>
    </form>
  );
}

/**
 * The practice business (owner, 2026-12-17): a separate business with fake data where testers try accounting and
 * payroll. Nothing in it touches BCS Wellness, and nothing leaves the app (no email, texts, payments or connections).
 */
function PracticeSettings() {
  const [v, setV] = useState<PracticeInfo | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    practice.info().then(setV).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, []);
  useEffect(load, [load]);

  function open(id: string) {
    rememberBusiness(id);
    window.location.assign("/team");
  }

  async function create() {
    setMessage(null);
    setBusy(true);
    try {
      const r = await practice.create();
      setMessage({ kind: "success", text: r.missed.length ? `The practice business is ready, but some fake records didn't go in: ${r.missed.join(", ")}.` : "The practice business is ready, filled with fake data." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not make it." });
    } finally {
      setBusy(false);
    }
  }

  const p = v?.practice;
  return (
    <section className="card stack" aria-labelledby="platform-practice">
      <h2 id="platform-practice">Practice business</h2>
      <p className="hint" style={{ margin: 0 }}>
        A separate business filled with fake clients, sales, expenses, bills and payroll people, for testers to try accounting and payroll. Nothing they do there touches
        BCS Wellness, and nothing leaves the app: no email or texts, no card payments, no bank, social or other connections. Invite each tester from its Team screen as an
        Owner (they get everything, payroll included). Anyone who owns it can reset it to fresh fake data.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {v &&
        (p ? (
          <>
            <p style={{ margin: 0 }}>
              Made {shortDate(dayIn(p.createdAt))} · {p.people} {p.people === 1 ? "person" : "people"}
            </p>
            {p.member ? (
              <button type="button" className="btn" onClick={() => open(p.id)}>
                Open the practice business
              </button>
            ) : (
              <p className="hint" style={{ margin: 0 }}>You&rsquo;re not in it now (a tester reset it). Ask a tester to invite you from its Team screen.</p>
            )}
          </>
        ) : (
          <button type="button" className="btn" onClick={create} disabled={busy}>
            {busy ? "Making it and filling in fake data…" : "Make the practice business"}
          </button>
        ))}
    </section>
  );
}
