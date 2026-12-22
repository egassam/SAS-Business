import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { BackLink } from "../components/BackLink";
import { AUTO_EMAIL_INFO, CAMPAIGN_LIMITS, campaignProblem, type AutoEmailSetting } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { autoEmails, type AutoEmail } from "../lib/autoEmails";
import { campaigns } from "../lib/campaigns";
import { useSession } from "../lib/session";

type Ready = { emailReady: boolean; address: string; suggestedAddress: string; bookingPath: string | null };

/** Automatic emails: "we miss you", a thank-you after a first visit, and birthdays. */
export function AutoEmails() {
  const { business } = useCurrentBusiness();
  const [list, setList] = useState<AutoEmail[] | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [addressMsg, setAddressMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    Promise.all([autoEmails.list(business.id), campaigns.settings(business.id)])
      .then(([l, s]) => {
        setList(l.emails);
        setReady(s);
        setAddress((a) => a || s.address || s.suggestedAddress);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load automatic emails."));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("marketing:write")) {
    return (
      <div className="stack">
        <PageTitle>Automatic emails</PageTitle>
        <Alert kind="info">Only the owner, admins and managers can change automatic emails.</Alert>
      </div>
    );
  }

  async function saveAddress(e: FormEvent) {
    e.preventDefault();
    setAddressMsg(null);
    try {
      await campaigns.saveSettings(business!.id, address);
      setAddressMsg({ kind: "success", text: "Mailing address saved." });
      load();
    } catch (err) {
      setAddressMsg({ kind: "error", text: err instanceof ApiError ? err.message : "The address didn't save." });
    }
  }

  const booking = ready?.bookingPath ? `${window.location.origin}${ready.bookingPath}` : "";
  return (
    <div className="stack">
      <BackLink fallback="marketing" />
      <PageTitle sub="Emails that go out on their own, at the right time, from your email address.">Automatic emails</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!list && !error && <p role="status">Loading…</p>}
      {ready && !ready.emailReady && (
        <Alert kind="info">
          To send these, first <Link to="/email">set up your email</Link>.
        </Alert>
      )}
      {ready && !ready.address && (
        <form className="card stack" onSubmit={saveAddress} noValidate aria-labelledby="auto-address-title">
          <h2 id="auto-address-title">Your mailing address</h2>
          <Field
            label="Mailing address on marketing emails"
            hint="The law (CAN-SPAM) requires a postal address on marketing emails. A PO box is fine."
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            autoComplete="street-address"
          />
          {addressMsg && <Alert kind={addressMsg.kind}>{addressMsg.text}</Alert>}
          <button className="btn btn-block" type="submit">
            Save the address
          </button>
        </form>
      )}
      <p className="hint" style={{ margin: 0 }}>
        They go only to clients with an email who haven't said no to specials and news, in the daytime, once each. Every email has your mailing address and a way to unsubscribe, and
        never mentions health details.
      </p>
      {list?.map((e) => <AutoEmailCard key={e.kind} businessId={business.id} email={e} booking={booking} onSaved={load} />)}
      <p className="hint" style={{ margin: 0 }}>
        Birthdays come from the date of birth on the client's intake form, or add one on their page. See who's past their usual time on <Link to="/bring-back">Bring clients back</Link>.
      </p>
    </div>
  );
}

function AutoEmailCard({ businessId, email, booking, onSaved }: { businessId: string; email: AutoEmail; booking: string; onSaved: () => void }) {
  const { me } = useSession();
  const info = AUTO_EMAIL_INFO[email.kind];
  // Without an online booking page to link to, an unsaved email starts with no button.
  const [f, setF] = useState<AutoEmailSetting>(() => {
    // The review request's button goes to the review link, never the booking page.
    const url = email.buttonUrl || (email.kind === "review" ? "" : booking);
    return { ...email, buttonUrl: url, buttonText: url || email.kind === "review" ? email.buttonText : "" };
  });
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<AutoEmailSetting>) => setF((x) => ({ ...x, ...p }));
  const titleId = `auto-${email.kind}-title`;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (f.kind === "review" && f.enabled && !f.buttonUrl.trim()) return setMsg({ kind: "error", text: "Add your review link first (for example your Google review link)." });
    const problem = campaignProblem(f);
    if (problem) return setMsg({ kind: "error", text: problem });
    setBusy(true);
    try {
      await autoEmails.save(businessId, f);
      setMsg({ kind: "success", text: f.enabled ? `${info.title} is on.` : `${info.title} is saved and off.` });
      onSaved();
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save." });
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setMsg(null);
    if (!me?.user.email) return;
    try {
      await autoEmails.test(businessId, f.kind, me.user.email);
      setMsg({ kind: "success", text: `A test copy of the saved email went to ${me.user.email}.` });
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof ApiError ? err.message : "The test didn't go out." });
    }
  }

  return (
    <form className="card stack" onSubmit={save} noValidate aria-labelledby={titleId}>
      <h2 id={titleId}>
        {info.title} <span className={email.enabled ? "badge badge-done" : "badge"}>{email.enabled ? "On" : "Off"}</span>
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        {info.when}
        {email.sentLast30Days || email.failedLast30Days
          ? ` Sent in the last 30 days: ${email.sentLast30Days}${email.failedLast30Days ? ` (${email.failedLast30Days} didn't go through)` : ""}.`
          : ""}
      </p>
      <label className="choice">
        <input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>
          <strong>Send automatically</strong>
        </span>
      </label>
      {info.daysLabel && (
        <div className="field">
          <label htmlFor={`auto-${email.kind}-days`}>{info.daysLabel}</label>
          <select id={`auto-${email.kind}-days`} value={f.days} onChange={(e) => set({ days: Number(e.target.value) })}>
            {info.dayChoices.map((d) => (
              <option key={d} value={d}>
                {email.kind === "miss_you" && d === 0 ? "The first day" : `${d} ${d === 1 ? "day" : "days"}`}
              </option>
            ))}
          </select>
        </div>
      )}
      {email.kind === "review" && (
        <Field
          label="Your review link"
          hint="Where the Leave a review button goes, for example your Google review link. If you added one on your Business page, it starts filled in."
          type="url"
          value={f.buttonUrl}
          maxLength={CAMPAIGN_LIMITS.buttonUrl}
          onChange={(e) => set({ buttonUrl: e.target.value })}
        />
      )}
      <details>
        <summary>Wording</summary>
        <div className="stack" style={{ marginTop: "0.75rem" }}>
          <Field label="Subject" value={f.subject} maxLength={CAMPAIGN_LIMITS.subject} onChange={(e) => set({ subject: e.target.value })} />
          <TextArea label="Message" hint="{first name} and {business} are filled in for each person." rows={7} value={f.body} maxLength={CAMPAIGN_LIMITS.body} onChange={(e) => set({ body: e.target.value })} />
          <Field label="Button (optional)" value={f.buttonText} maxLength={CAMPAIGN_LIMITS.buttonText} onChange={(e) => set({ buttonText: e.target.value })} />
          {email.kind !== "review" && (
            <Field label="Button goes to" hint="Your online booking page, for example." type="url" value={f.buttonUrl} maxLength={CAMPAIGN_LIMITS.buttonUrl} onChange={(e) => set({ buttonUrl: e.target.value })} />
          )}
        </div>
      </details>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <div className="row">
        <button className="btn" type="submit" disabled={busy}>
          Save
        </button>
        <button className="btn btn-secondary" type="button" onClick={test} aria-label={`Send a test to me: ${info.title}`}>
          Send a test to me
        </button>
      </div>
    </form>
  );
}
