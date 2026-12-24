import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { PHONE_VIA, PHONE_VIA_LABELS, type PhoneVia } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { useSession } from "../lib/session";

type Provider = "gmail" | "yahoo" | "icloud" | "outlook" | "ses" | "other";

const PROVIDERS: Record<Provider, { label: string; host: string; port: number; secure: boolean; steps: string[] }> = {
  gmail: {
    label: "Gmail",
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    steps: [
      "Go to myaccount.google.com and choose Security.",
      "Turn on 2-Step Verification if it is not on already (Google requires it for the next step).",
      "Search for “App passwords” at the top of the page, create one named No SAS Business, and copy the 16-letter password it shows.",
      "Paste that app password below. Your normal Gmail password will not work here.",
    ],
  },
  yahoo: {
    label: "Yahoo Mail",
    host: "smtp.mail.yahoo.com",
    port: 465,
    secure: true,
    steps: ["Go to your Yahoo Account Info, then Account security.", "Choose Generate app password, name it No SAS Business, and copy the password.", "Paste that app password below."],
  },
  icloud: {
    label: "iCloud Mail",
    host: "smtp.mail.me.com",
    port: 587,
    secure: false,
    steps: ["Go to account.apple.com and sign in.", "Under Sign-In and Security, choose App-Specific Passwords and create one named No SAS Business.", "Paste that password below."],
  },
  outlook: {
    label: "Outlook or Hotmail",
    host: "smtp-mail.outlook.com",
    port: 587,
    secure: false,
    steps: [
      "Microsoft has been turning off this kind of sign-in for personal Outlook and Hotmail accounts, so it may not work.",
      "If the test email fails, a free Gmail address used only for reminders is the easiest option.",
    ],
  },
  ses: {
    label: "Amazon SES",
    host: "email-smtp.us-east-2.amazonaws.com",
    port: 465,
    secure: true,
    steps: [
      "In the AWS console open Amazon SES, then SMTP settings, choose IAM SMTP credentials and Create SMTP credentials.",
      "Copy the SMTP user name and SMTP password it shows below. The password is shown only once.",
      "The email address must be at a domain verified in SES.",
    ],
  },
  other: { label: "Other (my own website's email)", host: "", port: 465, secure: true, steps: ["Your email or website provider lists these settings, usually under “SMTP” or “outgoing mail server”."] },
};

interface Settings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  hasPassword: boolean;
  fromName: string;
  fromAddress: string;
  repliesRead: boolean;
  contactPhone: string;
  phoneVia: PhoneVia;
  remindersEnabled: boolean;
  reminderHours: number;
  /** Text reminders to clients who agreed (owner, 2026-12-10). */
  textReminders: boolean;
  /** Whether the business has its own texting number. */
  hasTextNumber: boolean;
  /** Whether texts are being sent yet. */
  textingAvailable: boolean;
}

interface LogRow {
  kind: string;
  status: string;
  visitDate: string | null;
  error: string | null;
  createdAt: string;
  clientName: string | null;
}

/** Email account (the business's own mailbox) and appointment reminder settings. */
export function EmailSettings() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [s, setS] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<Provider>("gmail");
  const [password, setPassword] = useState("");
  const [testTo, setTestTo] = useState("");
  const [log, setLog] = useState<LogRow[]>([]);
  const [texts, setTexts] = useState<LogRow[]>([]);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Reloads only for another business; a late answer from an earlier load is dropped, so typing is kept.
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId) return;
    let current = true;
    api<Settings>(`/api/businesses/${businessId}/email/settings`).then((r) => {
      if (!current) return;
      setS(r);
      const match = r.host.startsWith("email-smtp.") ? "ses" : (Object.keys(PROVIDERS) as Provider[]).find((p) => p !== "other" && PROVIDERS[p].host === r.host);
      setProvider(r.host ? (match ?? "other") : "gmail");
    });
    // The list of sent emails needs two-step sign-in (it names clients); setting up email does not.
    api<{ emails: LogRow[] }>(`/api/businesses/${businessId}/email/log`)
      .then((r) => current && setLog(r.emails))
      .catch(() => current && setLog([]));
    api<{ texts: LogRow[] }>(`/api/businesses/${businessId}/texts/log`)
      .then((r) => current && setTexts(r.texts))
      .catch(() => current && setTexts([]));
    return () => {
      current = false;
    };
  }, [businessId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (me && !testTo) setTestTo(me.user.email);
  }, [me, testTo]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("business:manage")) return <Alert kind="info">Only the owner can set up email.</Alert>;
  if (!s) return <p role="status">Loading…</p>;

  const choose = (p: Provider) => {
    setProvider(p);
    if (p !== "other") setS({ ...s, host: PROVIDERS[p].host, port: PROVIDERS[p].port, secure: PROVIDERS[p].secure, user: p === "ses" ? s.user : "" });
  };

  async function save(e: FormEvent, enable?: boolean) {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    const host = provider === "other" || provider === "ses" ? s!.host || PROVIDERS[provider].host : PROVIDERS[provider].host;
    // Amazon SES and some providers sign in with a user name that is not the email address.
    const user = (provider === "ses" || provider === "other") && s!.user.trim() ? s!.user.trim() : s!.fromAddress;
    try {
      await api(`/api/businesses/${business!.id}/email/settings`, {
        method: "PUT",
        body: {
          host,
          port: provider === "other" ? s!.port : PROVIDERS[provider].port,
          secure: provider === "other" ? s!.secure : PROVIDERS[provider].secure,
          user,
          ...(password ? { password } : {}),
          fromName: s!.fromName,
          fromAddress: s!.fromAddress,
          repliesRead: s!.repliesRead,
          contactPhone: s!.contactPhone,
          phoneVia: s!.phoneVia,
          remindersEnabled: enable ?? s!.remindersEnabled,
          reminderHours: s!.reminderHours,
          textReminders: s!.textReminders,
        },
      });
      setPassword("");
      setMessage({ kind: "success", text: "Email settings saved." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setMessage(null);
    setBusy(true);
    try {
      await api(`/api/businesses/${business!.id}/email/test`, { body: { to: testTo } });
      setMessage({ kind: "success", text: `Test email sent to ${testTo}. Check that inbox (and its spam folder).` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The test email was not sent." });
    } finally {
      setBusy(false);
    }
  }

  const p = PROVIDERS[provider];
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Reminders are sent from your own email address, a set time before each appointment.">Email and reminders</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <form className="card stack" onSubmit={(e) => save(e)} noValidate>
        <h2>1. Your email account</h2>
        <fieldset>
          <legend className="legend">Which email do you use?</legend>
          <div className="method-grid">
            {(Object.keys(PROVIDERS) as Provider[]).map((k) => (
              <label key={k} className="choice">
                <input type="radio" name="provider" checked={provider === k} onChange={() => choose(k)} />
                <span>{PROVIDERS[k].label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <ol className="stack" style={{ paddingLeft: "1.25rem", margin: 0 }}>
          {p.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <Field label="Email address" type="email" autoComplete="email" value={s.fromAddress} onChange={(e) => setS({ ...s, fromAddress: e.target.value })} />
        <label className="choice">
          <input type="checkbox" checked={s.repliesRead} onChange={(e) => setS({ ...s, repliesRead: e.target.checked })} aria-describedby="replies-read-hint" />
          <span>
            I read replies sent to this address
            <span id="replies-read-hint" className="hint" style={{ display: "block" }}>
              Leave this off for an address with no mailbox (like info@ or no-reply@): client emails then ask clients to call instead of replying.
            </span>
          </span>
        </label>
        {(provider === "ses" || provider === "other") && (
          <Field
            label="SMTP user name"
            hint={provider === "ses" ? "Starts with AKIA. It is not your email address." : "Leave empty if it is the same as the email address."}
            autoComplete="off"
            value={s.user === s.fromAddress ? "" : s.user}
            onChange={(e) => setS({ ...s, user: e.target.value })}
          />
        )}
        <Field
          label={provider === "ses" ? "SMTP password" : provider === "other" ? "Email password" : "App password"}
          type="password"
          autoComplete="new-password"
          hint={s.hasPassword ? "A password is saved. Leave this empty to keep it." : "Stored encrypted. It is never shown again."}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {provider === "other" && (
          <div className="row">
            <Field label="Outgoing mail server (SMTP)" value={s.host} onChange={(e) => setS({ ...s, host: e.target.value.trim() })} />
            <Field label="Port" inputMode="numeric" value={String(s.port)} onChange={(e) => setS({ ...s, port: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
            <label className="choice">
              <input type="checkbox" checked={s.secure} onChange={(e) => setS({ ...s, secure: e.target.checked })} />
              <span>Use SSL (usually on for port 465, off for 587)</span>
            </label>
          </div>
        )}
        <Field label="Name clients see" hint="For example your business name." value={s.fromName} onChange={(e) => setS({ ...s, fromName: e.target.value })} />
        <Field label="Phone number for changes (optional)" hint="Shown in client emails and pages so clients can reach you." type="tel" value={s.contactPhone} onChange={(e) => setS({ ...s, contactPhone: e.target.value })} />
        <fieldset>
          <legend className="legend">Clients can reach you at that number by</legend>
          <div className="method-grid">
            {PHONE_VIA.map((v) => (
              <label key={v} className="choice">
                <input type="radio" name="phone-via" checked={s.phoneVia === v} onChange={() => setS({ ...s, phoneVia: v })} />
                <span>{PHONE_VIA_LABELS[v]}</span>
              </label>
            ))}
          </div>
          <p className="hint" style={{ margin: "0.5rem 0 0" }}>Client emails and pages say "call", "text" or "call or text" to match.</p>
        </fieldset>
        <button className="btn" type="submit" disabled={busy}>
          Save email account
        </button>
      </form>

      {s.host && s.fromAddress && (
        <section className="card stack" aria-labelledby="test-title">
          <h2 id="test-title">2. Send a test email</h2>
          <Field label="Send the test to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          <button className="btn btn-secondary" onClick={test} disabled={busy || !testTo}>
            {busy ? "Sending…" : "Send test email"}
          </button>
        </section>
      )}

      <form className="card stack" onSubmit={(e) => save(e)} noValidate>
        <h2>3. Appointment reminders</h2>
        <label className="choice">
          <input type="checkbox" checked={s.remindersEnabled} disabled={!s.host || !s.fromAddress} onChange={(e) => setS({ ...s, remindersEnabled: e.target.checked })} />
          <span>
            <strong>Send reminder emails</strong>
            <span className="hint">To clients who have an email address and have not been switched off on their client page.</span>
          </span>
        </label>
        <div className="field">
          <label htmlFor="hours">When to send</label>
          <select id="hours" value={s.reminderHours} onChange={(e) => setS({ ...s, reminderHours: Number(e.target.value) })}>
            {[2, 12, 24, 48, 72].map((h) => (
              <option key={h} value={h}>
                {h < 24 ? `${h} hours before` : h === 24 ? "1 day before" : `${h / 24} days before`}
              </option>
            ))}
          </select>
        </div>
        <label className="choice">
          <input type="checkbox" checked={s.textReminders} disabled={!s.hasTextNumber && !s.textReminders} onChange={(e) => setS({ ...s, textReminders: e.target.checked })} aria-describedby="texts-hint" />
          <span>
            <strong>Send reminder texts</strong>
            <span className="hint" id="texts-hint">
              To clients who agreed to texts: they tick "Text me reminders" when booking online, or you tick it on their client page after they say yes. Texts come from
              your business's own texting number and start with your business name.
            </span>
          </span>
        </label>
        {!s.hasTextNumber && (
          <p className="hint">
            Not available for your business yet: phone carriers want each business to have its own approved texting number. <Link to="/texting">See the price and ask for texting</Link>.
          </p>
        )}
        {s.hasTextNumber && s.textReminders && !s.textingAvailable && (
          <p className="hint" role="status">
            The phone carriers are still approving your texting number. Clients can already agree to texts when they book, and texts start once it's approved. <Link to="/texting">See where it stands</Link>.
          </p>
        )}
        <Alert kind="info">
          Reminders say only your business name, the date and time, and your phone number: never the service or anything about health.
        </Alert>
        <button className="btn" type="submit" disabled={busy}>
          Save reminder settings
        </button>
      </form>

      {(s.textReminders || texts.length > 0) && (
        <section className="stack" aria-labelledby="texts-title">
          <h2 id="texts-title">Recent texts</h2>
          {texts.length === 0 ? (
            <p className="muted">No texts sent yet.</p>
          ) : (
            <ul className="visit-list">
              {texts.map((r, i) => (
                <li key={i} className="card">
                  <strong>
                    Reminder text
                    {r.clientName && ` to ${r.clientName}`}
                    {r.visitDate && ` for ${shortDate(r.visitDate)}`}
                  </strong>
                  <span className={r.status === "failed" ? "error-text" : "hint"} style={{ display: "block" }}>
                    {r.status === "sent"
                      ? "Sent"
                      : r.status === "opted_out"
                        ? "Not sent: they replied STOP, so texts are off for them"
                        : r.status === "over_limit"
                          ? "Not sent: this month's texts are used up"
                          : r.status === "failed"
                          ? `Not sent: ${r.error ?? "unknown problem"}`
                          : "Sending"}{" "}
                    · {new Date(r.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="stack" aria-labelledby="log-title">
        <h2 id="log-title">Recent emails</h2>
        {log.length === 0 ? (
          <p className="muted">No emails sent yet.</p>
        ) : (
          <ul className="visit-list">
            {log.map((r, i) => (
              <li key={i} className="card">
                <strong>
                  {r.kind === "reminder" ? "Reminder" : r.kind === "confirmation" ? "Booking confirmation" : r.kind === "booking_refused" ? "Online booking not made (unpaid fee)" : "Test email"}
                  {r.clientName && ` to ${r.clientName}`}
                  {r.visitDate && ` for ${shortDate(r.visitDate)}`}
                </strong>
                <span className={r.status === "failed" ? "error-text" : "hint"} style={{ display: "block" }}>
                  {r.status === "sent" ? "Sent" : r.status === "failed" ? `Not sent: ${r.error ?? "unknown problem"}` : "Sending"} · {new Date(r.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
