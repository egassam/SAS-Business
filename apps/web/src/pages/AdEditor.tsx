import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  AD_GOALS,
  AD_LIMITS,
  AD_PLACES,
  AD_STATUSES,
  EMPTY_AD_COPY,
  PAID_AD_RULES,
  adBudget,
  adGoal,
  adIdeas,
  adWarnings,
  designKind,
  formatCents,
  parseDollars,
  type AdCopy,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { adUrl, ads as adsApi, isPrivateAddress, type Ad, type AdInput } from "../lib/ads";
import { useCurrentBusiness } from "../lib/business";
import { todayIn } from "../lib/dates";
import { designs as designsApi, type Design, type MarketingProfile } from "../lib/designs";

type Message = { kind: "success" | "error"; text: string } | null;

interface Form {
  name: string;
  goal: string;
  designId: string;
  landing: "booking" | "page";
  primaryText: string;
  headline: string;
  description: string;
  googleHeadlines: string;
  googleDescriptions: string;
  area: string;
  radius: string;
  daily: string;
  startDate: string;
  endDate: string;
  status: string;
}

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const copyOf = (f: Form): AdCopy => ({ primaryText: f.primaryText, headline: f.headline, description: f.description, googleHeadlines: lines(f.googleHeadlines), googleDescriptions: lines(f.googleDescriptions) });
const withCopy = (f: Form, c: AdCopy): Form => ({ ...f, primaryText: c.primaryText, headline: c.headline, description: c.description, googleHeadlines: c.googleHeadlines.join("\n"), googleDescriptions: c.googleDescriptions.join("\n") });
const formOf = (a: Ad): Form =>
  withCopy(
    {
      ...BLANK,
      name: a.name,
      goal: a.goal,
      designId: a.designId ?? "",
      landing: a.landing,
      area: a.area,
      radius: a.radiusMiles ? String(a.radiusMiles) : "",
      daily: a.dailyBudgetCents ? (a.dailyBudgetCents / 100).toFixed(2) : "",
      startDate: a.startDate ?? "",
      endDate: a.endDate ?? "",
      status: a.status,
    },
    a.copy,
  );
const BLANK: Form = {
  name: "", goal: "new-clients", designId: "", landing: "booking", primaryText: "", headline: "", description: "", googleHeadlines: "", googleDescriptions: "",
  area: "", radius: "", daily: "", startDate: "", endDate: "", status: "draft",
};

/** Make or change an ad, then post it yourself or run it as a paid ad, and record what it cost. */
export function AdEditor() {
  const { adId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [ad, setAd] = useState<Ad | null>(null);
  const [f, setF] = useState<Form | null>(adId ? null : BLANK);
  const [profile, setProfile] = useState<MarketingProfile | null>(null);
  const [designList, setDesignList] = useState<Design[]>([]);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);

  // Reloads only for another ad; a late answer from an earlier load is dropped, so typing is kept.
  const adBusinessId = business?.id;
  const load = useCallback(() => {
    if (!adBusinessId || !adId) return;
    let current = true;
    adsApi
      .get(adBusinessId, adId)
      .then((a) => {
        if (!current) return;
        setAd(a);
        setF(formOf(a));
      })
      .catch((e) => current && setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load this ad." }));
    return () => {
      current = false;
    };
  }, [adBusinessId, adId]);

  useEffect(() => {
    if (!adBusinessId) return;
    designsApi.profile(adBusinessId).then(setProfile).catch(() => setProfile(null));
    designsApi
      .list(adBusinessId)
      .then((d) => setDesignList(d.designs))
      .catch(() => setDesignList([]));
    return load();
  }, [adBusinessId, load]);

  if (!business) return <p role="status">Loading…</p>;
  const businessId = business.id;
  const set = (patch: Partial<Form>) => setF((cur) => (cur ? { ...cur, ...patch } : cur));

  function starter() {
    if (!f || !profile) return;
    const has = f.primaryText || f.headline || f.googleHeadlines;
    if (has && !window.confirm("Replace the words you have with starter words?")) return;
    set(withCopy(f, adIdeas(f.goal, profile.templateId, profile.name)));
    setMessage({ kind: "success", text: "Starter words filled in. Change anything you like." });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f) return;
    setMessage(null);
    const daily = parseDollars(f.daily || "0");
    const radius = f.radius ? Number(f.radius) : null;
    if (daily === null) return setMessage({ kind: "error", text: "Enter the daily budget in dollars, like 10." });
    if (radius !== null && (!Number.isInteger(radius) || radius < 1 || radius > 100)) return setMessage({ kind: "error", text: "Enter the distance in whole miles, from 1 to 100." });
    const body: AdInput = {
      name: f.name.trim(),
      goal: f.goal,
      designId: f.designId || null,
      landing: f.landing,
      copy: copyOf(f),
      area: f.area.trim(),
      radiusMiles: radius,
      dailyBudgetCents: daily,
      startDate: f.startDate || null,
      endDate: f.endDate || null,
      status: f.status,
    };
    setBusy(true);
    try {
      if (adId) {
        await adsApi.save(businessId, adId, body);
        setMessage({ kind: "success", text: "Ad saved." });
        load();
      } else {
        const { id } = await adsApi.create(businessId, body);
        navigate(`/marketing/ads/${id}`, { replace: true });
      }
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the ad." });
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage({ kind: "success", text: `${what} copied.` });
    } catch {
      setMessage({ kind: "error", text: "Couldn't copy here. Select the text and copy it instead." });
    }
  }

  async function toPlanner(link: string | null) {
    if (!ad) return;
    try {
      await api(`/api/businesses/${businessId}/posts`, {
        body: { date: todayIn(business!.timezone), channels: ["instagram", "facebook"], status: "planned", caption: [ad.copy.primaryText, link].filter(Boolean).join("\n\n"), notes: `Ad: ${ad.name}`, designId: ad.designId },
      });
      setMessage({ kind: "success", text: "Added to today in your post planner." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add it to the planner." });
    }
  }

  async function remove() {
    if (!ad || !window.confirm(`Delete the ad "${ad.name}"?`)) return;
    try {
      await adsApi.remove(businessId, ad.id);
      navigate("/marketing/ads");
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not delete the ad." });
    }
  }

  const copy = f ? copyOf(f) : EMPTY_AD_COPY;
  const warnings = adWarnings(copy);
  const link = ad ? adUrl(ad) : null;
  const daily = f ? parseDollars(f.daily || "0") : 0;
  const budget = f && daily !== null ? adBudget(daily, f.startDate || null, f.endDate || null) : { days: null, totalCents: null };
  const design = designList.find((d) => d.id === f?.designId);
  const count = (s: string, show: number) => `${s.length} characters${s.length > show ? `; about the first ${show} show before "See more"` : ""}.`;

  return (
    <div className="stack">
      <Link to="/marketing/ads">← Ads</Link>
      <PageTitle>{adId ? (ad?.name ?? "Ad") : "Make an ad"}</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!f && !message && <p role="status">Loading…</p>}
      {f && (
        <form className="stack" onSubmit={save} noValidate>
          <section className="card stack" aria-labelledby="ad-what">
            <h2 id="ad-what">The ad</h2>
            <Field label="Ad name (just for you)" value={f.name} maxLength={AD_LIMITS.name} onChange={(e) => set({ name: e.target.value })} hint="Like “Holiday gift cards”. It's part of the ad's link." />
            <div className="field">
              <label htmlFor="ad-goal">What it's for</label>
              <span id="ad-goal-hint" className="hint">
                {adGoal(f.goal).hint}
              </span>
              <select id="ad-goal" aria-describedby="ad-goal-hint" value={f.goal} onChange={(e) => set({ goal: e.target.value })}>
                {AD_GOALS.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ad-design">Picture</label>
              <span id="ad-design-hint" className="hint">
                One of your designs. A square post works for Facebook, Instagram and Google.
              </span>
              <select id="ad-design" aria-describedby="ad-design-hint" value={f.designId} onChange={(e) => set({ designId: e.target.value })}>
                <option value="">No picture yet</option>
                {designList.map((d) => (
                  <option key={d.id} value={d.id}>
                    {designKind(d.kind).label}: {d.fields.headline || d.fields.person || "untitled"}
                  </option>
                ))}
              </select>
            </div>
            <p style={{ margin: 0 }}>
              {design ? (
                <Link to={`/marketing/designs/${design.id}`}>Open the picture (to change or download it)</Link>
              ) : (
                <Link to={`/marketing/designs/new?kind=${adGoal(f.goal).designKind}`}>Make a picture in the design studio</Link>
              )}
            </p>
            <div className="field">
              <label htmlFor="ad-landing">Where the ad's link goes</label>
              <select id="ad-landing" value={f.landing} onChange={(e) => set({ landing: e.target.value as "booking" | "page" })}>
                <option value="booking">Your booking page (fewest steps to book)</option>
                <option value="page">Your business page (about you, then book)</option>
              </select>
            </div>
          </section>

          <section className="card stack" aria-labelledby="ad-words">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 id="ad-words">Words</h2>
              <button type="button" className="btn btn-secondary" onClick={starter} disabled={!profile}>
                Fill in starter words
              </button>
            </div>
            <fieldset className="stack">
              <legend className="legend">Facebook, Instagram and posts</legend>
              <TextArea label="Main words (above the picture)" rows={3} maxLength={AD_LIMITS.primaryText.max} value={f.primaryText} onChange={(e) => set({ primaryText: e.target.value })} hint={count(f.primaryText, AD_LIMITS.primaryText.show)} />
              <Field label="Headline (under the picture)" maxLength={AD_LIMITS.headline.max} value={f.headline} onChange={(e) => set({ headline: e.target.value })} hint={count(f.headline, AD_LIMITS.headline.show)} />
              <Field label="Description (small, under the headline)" maxLength={AD_LIMITS.description.max} value={f.description} onChange={(e) => set({ description: e.target.value })} hint={count(f.description, AD_LIMITS.description.show)} />
            </fieldset>
            <fieldset className="stack">
              <legend className="legend">Google search ads</legend>
              <TextArea
                label="Google headlines, one per line"
                rows={5}
                value={f.googleHeadlines}
                onChange={(e) => set({ googleHeadlines: e.target.value })}
                hint={`3 to 15 headlines, up to 30 characters each. Now: ${lines(f.googleHeadlines).length}${lines(f.googleHeadlines).some((l) => l.length > 30) ? "; one is too long" : ""}.`}
              />
              <TextArea
                label="Google descriptions, one per line"
                rows={3}
                value={f.googleDescriptions}
                onChange={(e) => set({ googleDescriptions: e.target.value })}
                hint={`2 to 4 descriptions, up to 90 characters each. Now: ${lines(f.googleDescriptions).length}${lines(f.googleDescriptions).some((l) => l.length > 90) ? "; one is too long" : ""}.`}
              />
            </fieldset>
            <div aria-live="polite">
              {warnings.length > 0 ? (
                <div className="alert alert-info stack">
                  <strong>Before you post, check these:</strong>
                  <ul style={{ margin: 0 }}>
                    {warnings.map((w) => (
                      <li key={w.where + w.text}>
                        <strong>{w.where === "facebook" ? "Facebook and Instagram: " : "Google: "}</strong>
                        {w.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                (f.primaryText || f.googleHeadlines) && <p className="hint" style={{ margin: 0 }}>✓ No problems found with the ad platforms' rules or privacy.</p>
              )}
            </div>
          </section>

          <section className="card stack" aria-labelledby="ad-paid">
            <h2 id="ad-paid">If you pay to run it</h2>
            <div className="field-pair">
              <Field label="Area (town or zip code)" maxLength={AD_LIMITS.area} value={f.area} onChange={(e) => set({ area: e.target.value })} />
              <Field label="Miles around it" inputMode="numeric" value={f.radius} onChange={(e) => set({ radius: e.target.value })} hint="Most local businesses use 5 to 15." />
            </div>
            <div className="field-pair">
              <Field label="Daily budget ($)" inputMode="decimal" value={f.daily} onChange={(e) => set({ daily: e.target.value })} hint="You can start with $5 to $10 a day." />
              <div className="field">
                <label htmlFor="ad-status">Status</label>
                <select id="ad-status" value={f.status} onChange={(e) => set({ status: e.target.value })}>
                  {AD_STATUSES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field-pair">
              <Field label="Starts" type="date" value={f.startDate} onChange={(e) => set({ startDate: e.target.value })} />
              <Field label="Ends" type="date" value={f.endDate} onChange={(e) => set({ endDate: e.target.value })} />
            </div>
            {budget.totalCents !== null && budget.totalCents > 0 && (
              <p className="hint" style={{ margin: 0 }}>
                {budget.days} days at {formatCents(daily ?? 0)} a day: about {formatCents(budget.totalCents)} in all.
              </p>
            )}
          </section>

          <div className="row">
            <button className="btn btn-block" type="submit" disabled={busy}>
              {adId ? "Save ad" : "Save and get the ad's link"}
            </button>
          </div>
        </form>
      )}

      {ad && f && (
        <>
          <section className="card stack" aria-labelledby="ad-link">
            <h2 id="ad-link">The ad's link</h2>
            {link ? (
              <>
                <p style={{ margin: 0, overflowWrap: "anywhere" }}>
                  <code>{link}</code>
                </p>
                {isPrivateAddress() && (
                  <Alert kind="info">
                    This copy of the app runs on your own computer, so this link only opens on your computer and Wi-Fi, not for people who see your ad. Paid ads with a link need the app
                    online. Until then, post ads yourself with your phone number; bookings are counted once the app is online.
                  </Alert>
                )}
                <p className="hint" style={{ margin: 0 }}>
                  Use this link in the ad. Bookings made through it are counted for this ad. Nothing about the person is sent to Facebook or Google.
                </p>
                <div>
                  <button type="button" className="btn btn-secondary" onClick={() => copyText(link, "Link")}>
                    Copy the link
                  </button>
                </div>
              </>
            ) : (
              <Alert kind="info">
                Turn on <Link to="/online-booking">online booking</Link> or your <Link to="/marketing/page">business page</Link> to get a link for this ad.
              </Alert>
            )}
          </section>

          <section className="card stack" aria-labelledby="ad-post">
            <h2 id="ad-post">Post it yourself (free)</h2>
            <ol className="stack" style={{ margin: 0, paddingLeft: "1.25rem" }}>
              <li>{design ? <Link to={`/marketing/designs/${design.id}`}>Download the picture</Link> : "Choose or make a picture above."}</li>
              <li>Copy the words and link, then post on Instagram, Facebook or your Google Business Profile.</li>
            </ol>
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={() => copyText([ad.copy.primaryText, link].filter(Boolean).join("\n\n"), "Words and link")}>
                Copy words and link
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => toPlanner(link)}>
                Add to post planner
              </button>
            </div>
          </section>

          <PaidSteps ad={ad} link={link} onCopy={copyText} />
          <Results ad={ad} businessId={businessId} today={todayIn(business.timezone)} onDone={(m) => (setMessage(m), load())} />

          {ad.spend.length === 0 && (
            <div>
              <button type="button" className="btn btn-danger" onClick={remove}>
                Delete ad
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function CopyRow({ label, text, onCopy }: { label: string; text: string; onCopy: (t: string, what: string) => void }) {
  if (!text) return null;
  return (
    <li className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
      <span style={{ overflowWrap: "anywhere", flex: "1 1 12rem" }}>
        <strong>{label}:</strong> {text.split("\n").length > 1 ? text.split("\n").join(" · ") : text}
      </span>
      <button type="button" className="btn btn-secondary" onClick={() => onCopy(text, label)}>
        Copy<span className="visually-hidden"> {label}</span>
      </button>
    </li>
  );
}

function PaidSteps({ ad, link, onCopy }: { ad: Ad; link: string | null; onCopy: (t: string, what: string) => void }) {
  const area = [ad.area, ad.radiusMiles ? `${ad.radiusMiles} miles around` : ""].filter(Boolean).join(", ");
  return (
    <section className="card stack" aria-labelledby="ad-run">
      <h2 id="ad-run">Run it as a paid ad</h2>
      <div className="alert alert-info stack">
        <strong>Keep your clients' privacy (HIPAA):</strong>
        <ul style={{ margin: 0 }}>
          {PAID_AD_RULES.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </div>

      <h3 style={{ margin: 0 }}>Facebook and Instagram</h3>
      <ol className="stack" style={{ margin: 0, paddingLeft: "1.25rem" }}>
        <li>
          Open{" "}
          <a href="https://adsmanager.facebook.com/" target="_blank" rel="noreferrer">
            Meta Ads Manager<span className="visually-hidden"> (opens in a new tab)</span>
          </a>{" "}
          and create a campaign. Choose the <strong>Traffic</strong> goal.
        </li>
        <li>
          Set the place to {area ? <strong>{area}</strong> : "your town and a few miles around it"}, ages 18 and up. Leave detailed targeting empty.
        </li>
        <li>Set the budget{ad.dailyBudgetCents ? ` to ${formatCents(ad.dailyBudgetCents)} a day` : ""} and the dates.</li>
        <li>Upload the picture, then paste these:</li>
      </ol>
      <ul className="stack" style={{ margin: 0, paddingLeft: 0, listStyle: "none" }}>
        <CopyRow label="Primary text" text={ad.copy.primaryText} onCopy={onCopy} />
        <CopyRow label="Headline" text={ad.copy.headline} onCopy={onCopy} />
        <CopyRow label="Description" text={ad.copy.description} onCopy={onCopy} />
        <CopyRow label="Website URL" text={link ?? ""} onCopy={onCopy} />
      </ul>

      <h3 style={{ margin: 0 }}>Google</h3>
      <ol className="stack" style={{ margin: 0, paddingLeft: "1.25rem" }}>
        <li>
          Open{" "}
          <a href="https://ads.google.com/" target="_blank" rel="noreferrer">
            Google Ads<span className="visually-hidden"> (opens in a new tab)</span>
          </a>{" "}
          and make a <strong>Search</strong> campaign (people searching for what you do, nearby).
        </li>
        <li>Set the location to {area ? <strong>{area}</strong> : "your area"}. Don't add audience segments about health.</li>
        <li>Paste the headlines and descriptions, and the link as the final URL:</li>
      </ol>
      <ul className="stack" style={{ margin: 0, paddingLeft: 0, listStyle: "none" }}>
        <CopyRow label="Headlines" text={ad.copy.googleHeadlines.join("\n")} onCopy={onCopy} />
        <CopyRow label="Descriptions" text={ad.copy.googleDescriptions.join("\n")} onCopy={onCopy} />
        <CopyRow label="Final URL" text={link ?? ""} onCopy={onCopy} />
      </ul>
      <p className="hint" style={{ margin: 0 }}>
        Then set this ad's status to Running. Each week, type what the platform says you spent below.
      </p>
    </section>
  );
}

function Results({ ad, businessId, today, onDone }: { ad: Ad; businessId: string; today: string; onDone: (m: Message) => void }) {
  const n = ad.numbers;
  const [date, setDate] = useState(today);
  const [place, setPlace] = useState("meta");
  const [spend, setSpend] = useState("");
  const [impressions, setImpressions] = useState("");
  const [clicks, setClicks] = useState("");
  const [addExpense, setAddExpense] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const money = (c: number | null) => (c === null ? "—" : formatCents(c));
  const placeLabel = (p: string) => AD_PLACES.find((x) => x.id === p)?.label ?? p;

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseDollars(spend);
    const imp = Number(impressions || "0");
    const cl = Number(clicks || "0");
    if (cents === null || !spend) return setError("Enter what was spent in dollars, like 25.50.");
    if (![imp, cl].every((v) => Number.isInteger(v) && v >= 0)) return setError("Enter views and clicks as whole numbers.");
    try {
      const r = await adsApi.addSpend(businessId, ad.id, { date, place, spendCents: cents, impressions: imp, clicks: cl, addExpense });
      setSpend("");
      setImpressions("");
      setClicks("");
      onDone({ kind: "success", text: r.addedToExpenses ? "Spending saved and added to your expenses." : "Spending saved." });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }

  async function removeSpend(id: string) {
    if (!window.confirm("Remove this spending? If it's in your expenses, it comes out of those too.")) return;
    try {
      await adsApi.removeSpend(businessId, ad.id, id);
      onDone({ kind: "success", text: "Spending removed." });
    } catch (err) {
      onDone({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove it." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="ad-results">
      <h2 id="ad-results">Results</h2>
      <div className="table-wrap">
        <table className="report-table">
          <caption className="visually-hidden">What this ad brought in</caption>
          <tbody>
            <tr>
              <th scope="row">Bookings from the ad's link</th>
              <td className="num">{n.bookings}</td>
            </tr>
            <tr>
              <th scope="row">New clients</th>
              <td className="num">{n.newClients}</td>
            </tr>
            <tr>
              <th scope="row">Sales from those visits</th>
              <td className="num">{formatCents(n.salesCents)}</td>
            </tr>
            <tr>
              <th scope="row">Spent</th>
              <td className="num">{formatCents(n.spendCents)}</td>
            </tr>
            <tr>
              <th scope="row">Clicks</th>
              <td className="num">{n.clicks}</td>
            </tr>
            <tr>
              <th scope="row">Cost per click</th>
              <td className="num">{money(n.costPerClickCents)}</td>
            </tr>
            <tr className="is-subtotal">
              <th scope="row">Cost per new client</th>
              <td className="num">{money(n.costPerNewClientCents)}</td>
            </tr>
            <tr>
              <th scope="row">Sales for each $1 spent</th>
              <td className="num">{n.returnPerDollar === null ? "—" : `$${n.returnPerDollar.toFixed(2)}`}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <form className="stack" onSubmit={add} noValidate aria-labelledby="ad-spend-title">
        <h3 id="ad-spend-title" style={{ margin: 0 }}>
          Add spending
        </h3>
        <p className="hint" style={{ margin: 0 }}>
          From the platform's results page. Views and clicks are optional.
        </p>
        {error && <Alert kind="error">{error}</Alert>}
        <div className="field-pair">
          <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <div className="field">
            <label htmlFor="ad-place">Where</label>
            <select id="ad-place" value={place} onChange={(e) => setPlace(e.target.value)}>
              {AD_PLACES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <Field label="Amount spent ($)" inputMode="decimal" value={spend} onChange={(e) => setSpend(e.target.value)} />
        <div className="field-pair">
          <Field label="Views (impressions)" inputMode="numeric" value={impressions} onChange={(e) => setImpressions(e.target.value)} />
          <Field label="Clicks" inputMode="numeric" value={clicks} onChange={(e) => setClicks(e.target.value)} />
        </div>
        <label className="choice">
          <input type="checkbox" checked={addExpense} onChange={() => setAddExpense(!addExpense)} />
          <span>
            <strong>Add to my expenses</strong>
            <span className="hint">As Advertising and marketing, paid by card (owner and bookkeeper only).</span>
          </span>
        </label>
        <div>
          <button className="btn btn-secondary" type="submit">
            Add spending
          </button>
        </div>
      </form>

      {ad.spend.length > 0 && (
        <ul className="stack" style={{ margin: 0, paddingLeft: 0, listStyle: "none" }} aria-label="Spending so far">
          {ad.spend.map((s) => (
            <li key={s.id} className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <span>
                {s.date} · {placeLabel(s.place)} · {formatCents(s.spendCents)}
                {s.clicks > 0 && ` · ${s.clicks} clicks`}
                {s.inExpenses && " · in expenses"}
              </span>
              <button type="button" className="btn btn-secondary" onClick={() => removeSpend(s.id)}>
                Remove<span className="visually-hidden"> spending of {formatCents(s.spendCents)} on {s.date}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
