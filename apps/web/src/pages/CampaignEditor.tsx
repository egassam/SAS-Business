import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { CAMPAIGN_AUDIENCES, CAMPAIGN_DAYS, CAMPAIGN_LIMITS, campaignProblem, campaignStarters, personalize, type CampaignAudience } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { campaigns as api, type Campaign, type CampaignInput, type CampaignPerson } from "../lib/campaigns";
import { dayIn, longDate, shortDate, timeIn } from "../lib/dates";
import { useSession } from "../lib/session";
import { STATE_LABELS } from "./Campaigns";

const THING: Record<string, string> = { massage: "massage", medical: "visit", wellness: "session", salon: "appointment", studio: "lesson", lessons: "lesson", beauty: "appointment", restaurant: "meal" };

const SKIPPED: Record<string, string> = {
  said_no: "they said no to these emails, or have no email address now",
  limit: "they already got as many marketing emails that week as you allow",
  stopped: "the campaign was stopped first",
};

/** Write, test and send a campaign; or see how a sent one went. */
export function CampaignEditor() {
  const { campaignId } = useParams();
  return <CampaignPage key={campaignId ?? "new"} />;
}

function CampaignPage() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const { campaignId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [c, setC] = useState<Campaign | null>(null);
  const [f, setF] = useState<CampaignInput | null>(null);
  const [savedId, setSavedId] = useState<string | null>(campaignId ?? null);
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof api.settings>> | null>(null);
  const [reach, setReach] = useState<{ count: number; noEmail: number; saidNo: number; limited: number } | null>(null);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("09:00");
  const [people, setPeople] = useState<CampaignPerson[] | null>(null);
  const [testTo, setTestTo] = useState(me?.user.email ?? "");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // A message from before the page moved to the saved campaign's own address.
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>((location.state as { message?: { kind: "success"; text: string } } | null)?.message ?? null);
  const messageRef = useRef<HTMLDivElement>(null);
  const businessId = business?.id;
  const name = business?.branding.displayName ?? "";
  const starters = campaignStarters(name, THING[business?.templateId ?? ""] ?? "visit");

  // ?start= opens on one of the ideas (the Import screen offers "We've moved our booking").
  const start = new URLSearchParams(useLocation().search).get("start");

  const load = useCallback(() => {
    if (!businessId) return;
    Promise.all([api.settings(businessId), campaignId ? api.get(businessId, campaignId) : null])
      .then(([s, camp]) => {
        setSettings(s);
        const booking = s.bookingPath ? `${window.location.origin}${s.bookingPath}` : "";
        if (camp) {
          setC(camp);
          setF((x) => x ?? { subject: camp.subject, body: camp.body, buttonText: camp.buttonText, buttonUrl: camp.buttonUrl, audience: camp.audience, audienceDays: camp.audienceDays });
        } else {
          const st = starters.find((x) => x.id === start) ?? starters[0]!;
          setF((x) => x ?? { subject: st.subject, body: st.body, buttonText: st.buttonText, buttonUrl: booking, audience: "all", audienceDays: 90 });
        }
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the campaign." }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, campaignId]);
  useEffect(load, [load]);

  // Who it reaches, as the audience changes.
  useEffect(() => {
    if (!businessId || !f) return;
    api.audience(businessId, f.audience, f.audienceDays).then(setReach).catch(() => setReach(null));
  }, [businessId, f?.audience, f?.audienceDays]); // eslint-disable-line react-hooks/exhaustive-deps

  // While it's going out, check progress every few seconds.
  useEffect(() => {
    if ((c?.state !== "sending" && c?.state !== "scheduled") || !businessId) return;
    const t = setInterval(() => api.watch(businessId, c.id).then(setC).catch(() => {}), 4000);
    return () => clearInterval(t);
  }, [c?.state, c?.id, businessId]);

  // The report: who it went to and when.
  const done = c ? c.counts.sent + c.counts.failed + c.counts.skipped : 0;
  useEffect(() => {
    if (!businessId || !c || c.state === "draft" || c.state === "scheduled") return;
    api.recipients(businessId, c.id).then((r) => setPeople(r.people)).catch(() => {});
  }, [businessId, c?.id, c?.state, done]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write") || !business.permissions.includes("phi:read")) {
    return (
      <div className="stack">
        <PageTitle>Email campaign</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can send email campaigns.</Alert>
      </div>
    );
  }
  if (!f) return <p role="status">Loading…</p>;
  const draft = !c || c.state === "draft";
  const set = (change: Partial<CampaignInput>) => setF({ ...f, ...change });
  const show = (kind: "success" | "error" | "info", text: string) => {
    setMessage({ kind, text });
    setTimeout(() => messageRef.current?.focus(), 0);
  };

  async function save(): Promise<string | null> {
    const problem = campaignProblem(f!);
    if (problem) {
      show("error", problem);
      return null;
    }
    try {
      if (savedId) {
        await api.update(business!.id, savedId, f!);
        return savedId;
      }
      const r = await api.create(business!.id, f!);
      setSavedId(r.id);
      return r.id;
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Could not save.");
      return null;
    }
  }

  async function saveDraft() {
    const id = await save();
    if (id) {
      if (!campaignId) navigate(`/marketing/campaigns/${id}`, { replace: true, state: { message: { kind: "success", text: "Draft saved." } } });
      else show("success", "Draft saved.");
    }
  }

  async function sendTest() {
    if (!/^\S+@\S+\.\S+$/.test(testTo.trim())) return show("error", "Enter the email address for the test, like you@example.com.");
    setBusy(true);
    const id = await save();
    if (id) {
      try {
        await api.test(business!.id, id, testTo.trim(), me?.user.name ?? "");
        show("success", `A test copy went to ${testTo.trim()}. Check how it looks before sending.`);
      } catch (err) {
        show("error", err instanceof ApiError ? err.message : "The test did not go out.");
      }
    }
    setBusy(false);
  }

  async function send() {
    setBusy(true);
    const id = await save();
    if (id) {
      try {
        const r = await api.send(business!.id, id);
        setConfirm(false);
        const text = `Sending to ${r.recipients} ${r.recipients === 1 ? "person" : "people"}. They go out a few at a time; you can leave this page.`;
        if (!campaignId) navigate(`/marketing/campaigns/${id}`, { replace: true, state: { message: { kind: "success", text } } });
        else {
          setC(await api.get(business!.id, id));
          show("success", text);
        }
      } catch (err) {
        show("error", err instanceof ApiError ? err.message : "The campaign was not sent.");
      }
    }
    setBusy(false);
  }

  async function schedule() {
    if (!date || !/^\d{2}:\d{2}$/.test(time)) return show("error", "Choose the day and time it should go out.");
    setBusy(true);
    const id = await save();
    if (id) {
      try {
        await api.schedule(business!.id, id, { date, minute: Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) });
        const text = "Scheduled. It goes out by itself; you can close the app.";
        if (!campaignId) navigate(`/marketing/campaigns/${id}`, { replace: true, state: { message: { kind: "success", text } } });
        else {
          setC(await api.get(business!.id, id));
          show("success", text);
        }
      } catch (err) {
        show("error", err instanceof ApiError ? err.message : "The campaign was not scheduled.");
      }
    }
    setBusy(false);
  }

  async function unschedule() {
    try {
      await api.cancel(business!.id, c!.id);
      setC(await api.get(business!.id, c!.id));
      setWhen("later");
      show("success", "It won't go out. It's a draft again, so you can change it or send it.");
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Could not stop it.");
    }
  }

  async function stop() {
    try {
      await api.cancel(business!.id, c!.id);
      setC(await api.get(business!.id, c!.id));
      show("success", "Stopped. Nobody else will get it.");
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Could not stop it.");
    }
  }

  async function remove() {
    if (!savedId) return navigate("/marketing/campaigns");
    try {
      await api.remove(business!.id, savedId);
      navigate("/marketing/campaigns");
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Could not delete.");
    }
  }

  async function copy() {
    try {
      const r = await api.create(business!.id, { subject: f!.subject, body: f!.body, buttonText: f!.buttonText, buttonUrl: f!.buttonUrl, audience: f!.audience, audienceDays: f!.audienceDays });
      navigate(`/marketing/campaigns/${r.id}`);
    } catch (err) {
      show("error", err instanceof ApiError ? err.message : "Could not copy.");
    }
  }

  const preview = { name: "Alex", business: name };
  const missing = settings ? (!settings.emailReady ? "email" : !settings.address ? "address" : null) : null;

  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <p>
        <Link to="/marketing/campaigns">
          <span aria-hidden="true">‹ </span>Email campaigns
        </Link>
      </p>
      <PageTitle sub={draft ? "Write it, send yourself a test, then send it." : undefined}>{draft ? (savedId ? "Campaign draft" : "New campaign") : c!.subject}</PageTitle>
      <div ref={messageRef} tabIndex={-1}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>

      {c?.state === "scheduled" && (
        <section className="card stack" aria-labelledby="campaign-scheduled-title">
          <h2 id="campaign-scheduled-title">Scheduled</h2>
          <p style={{ margin: 0 }}>
            Goes out {longDate(dayIn(c.scheduledFor!, business.timezone))} at {timeIn(c.scheduledFor!, business.timezone)}, to whoever is in the group then.
          </p>
          {c.problem === "email_off" && <Alert kind="error">Its time has come, but your business email isn't set up. It goes out once you set it up in Email and reminders.</Alert>}
          <div>
            <button type="button" className="btn btn-secondary" onClick={unschedule}>
              Change it or don't send it
            </button>
          </div>
        </section>
      )}

      {!draft && c && c.state !== "scheduled" && (
        <section className="card stack" aria-labelledby="campaign-status-title">
          <h2 id="campaign-status-title">
            {STATE_LABELS[c.state]} <span className="hint">· {shortDate(dayIn(c.startedAt ?? c.createdAt, business?.timezone))}</span>
          </h2>
          <dl className="summary-cards">
            <div className="summary-card">
              <dt>Sent</dt>
              <dd>{c.counts.sent}</dd>
            </div>
            <div className="summary-card">
              <dt>Still to go</dt>
              <dd>{c.counts.waiting}</dd>
            </div>
            <div className={`summary-card${c.counts.failed ? " is-bad" : ""}`}>
              <dt>Didn't go through</dt>
              <dd>{c.counts.failed}</dd>
            </div>
          </dl>
          {c.scheduledFor && c.startedAt && (
            <p className="hint" style={{ margin: 0 }}>
              Scheduled for {shortDate(dayIn(c.scheduledFor, business.timezone))} at {timeIn(c.scheduledFor, business.timezone)}; started at {timeIn(c.startedAt, business.timezone)}.
            </p>
          )}
          {c.problem === "nobody" && <Alert kind="info">Nobody in the group could get it when its time came, so nothing was sent.</Alert>}
          {c.counts.skipped > 0 && <p className="hint" style={{ margin: 0 }}>{c.counts.skipped} skipped; the list below says why.</p>}
          <div className="row">
            {c.state === "sending" && (
              <button type="button" className="btn btn-danger" onClick={stop}>
                Stop sending
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={copy}>
              Copy as a new campaign
            </button>
          </div>
        </section>
      )}

      {people && people.length > 0 && c && c.state !== "draft" && c.state !== "scheduled" && (
        <section className="card stack" aria-labelledby="campaign-people-title">
          <h2 id="campaign-people-title">Who it went to</h2>
          <ul className="visit-list" aria-labelledby="campaign-people-title">
            {people.map((p) => (
              <li key={p.clientId}>
                <Link to={`/clients/${p.clientId}`}>{p.name}</Link>
                <span className="hint" style={{ display: "block" }}>
                  {p.status === "sent" && p.sentAt
                    ? `Sent ${shortDate(dayIn(p.sentAt, business.timezone))} at ${timeIn(p.sentAt, business.timezone)}`
                    : p.status === "sending"
                      ? "Still to go"
                      : p.status === "failed"
                        ? `Didn't go through. ${p.reason ?? ""}`
                        : `Skipped: ${SKIPPED[p.reason ?? ""] ?? "they said no to these emails, or the campaign was stopped"}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {draft && (
        <>
          {missing === "email" && (
            <Alert kind="info">
              Campaigns are sent from your business email. Set it up first: <Link to="/email">Email and reminders</Link>.
            </Alert>
          )}
          {missing === "address" && (
            <Alert kind="info">
              Add your mailing address before sending (the law requires it on marketing emails): <Link to="/marketing/campaigns">Email campaigns</Link>, then Your mailing address.
            </Alert>
          )}
          <section className="card stack" aria-labelledby="campaign-write-title">
            <h2 id="campaign-write-title">Message</h2>
            <div className="field">
              <label htmlFor="campaign-starter">Start from an idea (optional)</label>
              <select
                id="campaign-starter"
                defaultValue=""
                onChange={(e) => {
                  const st = starters.find((x) => x.id === e.target.value);
                  if (st) set({ subject: st.subject, body: st.body, buttonText: st.buttonText });
                }}
              >
                <option value="">Choose an idea…</option>
                {starters.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <Field label="Subject" value={f.subject} maxLength={CAMPAIGN_LIMITS.subject} onChange={(e) => set({ subject: e.target.value })} autoComplete="off" />
            <TextArea
              label="Message"
              hint="{first name} becomes each person's first name. Same message for everyone: no health details or anything personal."
              rows={8}
              value={f.body}
              maxLength={CAMPAIGN_LIMITS.body}
              onChange={(e) => set({ body: e.target.value })}
            />
            <div className="row">
              <Field label="Button (optional)" hint="Like Book now." value={f.buttonText} maxLength={CAMPAIGN_LIMITS.buttonText} onChange={(e) => set({ buttonText: e.target.value })} autoComplete="off" />
              <Field
                label="Button goes to"
                type="url"
                hint={settings?.bookingPath ? "Your booking page is filled in. Use your website once you're online." : "Your website or booking page, starting with https://."}
                value={f.buttonUrl}
                maxLength={CAMPAIGN_LIMITS.buttonUrl}
                onChange={(e) => set({ buttonUrl: e.target.value })}
                autoComplete="off"
              />
            </div>
          </section>

          <section className="card stack" aria-labelledby="campaign-who-title">
            <h2 id="campaign-who-title">Who gets it</h2>
            <fieldset className="stack" style={{ gap: "0.5rem" }}>
              <legend className="legend">Send to</legend>
              {CAMPAIGN_AUDIENCES.map((a) => (
                <label key={a.id} className="choice">
                  <input type="radio" name="campaign-audience" checked={f.audience === a.id} onChange={() => set({ audience: a.id as CampaignAudience })} />
                  <span>{a.label}</span>
                </label>
              ))}
            </fieldset>
            {f.audience !== "all" && (
              <div className="field">
                <label htmlFor="campaign-days">{f.audience === "lapsed" ? "Not in for at least" : "Came in within the last"}</label>
                <select id="campaign-days" value={f.audienceDays} onChange={(e) => set({ audienceDays: Number(e.target.value) })}>
                  {CAMPAIGN_DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d === 365 ? "a year" : `${d} days`}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {reach && (
              <p role="status" style={{ margin: 0 }}>
                Goes to <strong>{reach.count}</strong> {reach.count === 1 ? "person" : "people"}.
                {reach.noEmail > 0 && ` ${reach.noEmail} in this group ${reach.noEmail === 1 ? "has" : "have"} no email address.`}
                {reach.limited > 0 && ` ${reach.limited} already got as many marketing emails this week as you allow.`}
                {reach.saidNo > 0 && ` ${reach.saidNo} said no to these emails.`}
              </p>
            )}
            <p className="hint" style={{ margin: 0 }}>
              "Came in" means checked out at the register. Customers can say no to these emails at any time: they reply "unsubscribe", and you turn it off on their page.
            </p>
          </section>
        </>
      )}

      <section className="card stack" aria-labelledby="campaign-preview-title">
        <h2 id="campaign-preview-title">How it looks</h2>
        <p className="hint" style={{ margin: 0 }}>For a customer named Alex.</p>
        <div className="email-preview">
          <p className="email-preview-subject">
            <span className="hint">Subject:</span> {personalize(f.subject, preview)}
          </p>
          <div className="email-preview-head">{name}</div>
          <div className="email-preview-body">
            {personalize(f.body, preview)
              .split(/\n{2,}/)
              .map((p, i) => (
                <p key={i} className="pre-line">
                  {p}
                </p>
              ))}
            {f.buttonText && <span className="email-preview-button">{personalize(f.buttonText, preview)}</span>}
          </div>
          <p className="hint pre-line">
            {name}
            {settings?.address ? `\n${settings.address}` : "\n[your mailing address]"}
            {`\n\nYou're getting this because you're a customer of ${name}. Don't want these emails? Reply with the word "unsubscribe" and we'll take you off the list.`}
          </p>
        </div>
      </section>

      {draft && (
        <section className="card stack" aria-labelledby="campaign-send-title">
          <h2 id="campaign-send-title">Test and send</h2>
          <div className="row" style={{ alignItems: "end" }}>
            <Field label="Send a test to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} autoComplete="email" />
            <button type="button" className="btn btn-secondary" onClick={sendTest} disabled={busy}>
              Send test
            </button>
          </div>
          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">When it goes out</legend>
            <label className="choice">
              <input type="radio" name="campaign-when" checked={when === "now"} onChange={() => setWhen("now")} />
              <span>Now</span>
            </label>
            <label className="choice">
              <input type="radio" name="campaign-when" checked={when === "later"} onChange={() => (setWhen("later"), setConfirm(false))} />
              <span>On a day and time I choose</span>
            </label>
          </fieldset>
          {when === "later" && (
            <div className="row">
              <Field label="Day" type="date" value={date} min={dayIn(new Date().toISOString(), business.timezone)} onChange={(e) => setDate(e.target.value)} />
              <Field label="Time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </div>
          )}
          <div className="row">
            <button type="button" className="btn btn-secondary" onClick={saveDraft} disabled={busy}>
              Save draft
            </button>
            {when === "later" ? (
              <button type="button" className="btn" onClick={schedule} disabled={busy}>
                Schedule it
              </button>
            ) : (
              <button type="button" className="btn" aria-expanded={confirm} onClick={() => setConfirm(!confirm)} disabled={busy || !reach?.count}>
                Send to {reach?.count ?? 0} {reach?.count === 1 ? "person" : "people"}
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={remove}>
              Delete draft
            </button>
          </div>
          {confirm && (
            <div className="card row">
              <span>
                Send "{personalize(f.subject, { name: "", business: name })}" to {reach?.count} {reach?.count === 1 ? "person" : "people"}? This can't be undone.
              </span>
              <button type="button" className="btn" onClick={send} disabled={busy}>
                Yes, send it
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>
                Not yet
              </button>
            </div>
          )}
          <p className="hint" style={{ margin: 0 }}>
            Emails go out a few at a time from {settings?.fromAddress || "your business email"} (email providers limit how fast one address can send, often about 500 a day for Gmail).
          </p>
        </section>
      )}
    </div>
  );
}
