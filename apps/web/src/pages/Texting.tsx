import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { SUBSCRIPTION_PRICES as P, US_STATES, applicationProblem, formatCents, type OverLimit, type TextingApplication } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { texting, type TextingView } from "../lib/texting";

const EMPTY: TextingApplication = { legalName: "", businessType: "sole", ein: "", website: "https://", address1: "", address2: "", city: "", state: "", zip: "", firstName: "", lastName: "", email: "", phone: "" };
const said = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Texting, a paid add-on (owner, 2026-12-24): asking for it, where the application stands, and the month's use. */
export function Texting() {
  const { business } = useCurrentBusiness();
  const [params, setParams] = useSearchParams();
  const [v, setV] = useState<TextingView | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [over, setOver] = useState<OverLimit | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const fromStripe = useRef(false);

  const show = useCallback((next: TextingView) => {
    setV(next);
    if (next.details) setForm(next.details);
    setOver(next.overLimit);
  }, []);

  useEffect(() => {
    if (!business) return;
    if (params.get("session")) {
      fromStripe.current = true;
      setParams({}, { replace: true });
      return;
    }
    texting
      .get(business.id)
      .then((next) => {
        show(next);
        if (fromStripe.current) {
          fromStripe.current = false;
          setMessage(next.setupPaid ? { kind: "success", text: "Paid. Thank you! We'll email you when your application goes in." } : { kind: "error", text: "Stripe hasn't confirmed the payment yet. Reload this page in a minute." });
        }
      })
      .catch((e) => setMessage({ kind: "error", text: said(e, "Could not load texting.") }));
  }, [business, params, setParams, show]);

  if (!business) return null;
  if (!v) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p>Loading…</p>;

  const set = (k: keyof TextingApplication) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  async function run(work: () => Promise<TextingView>, done: string) {
    setMessage(null);
    setBusy(true);
    try {
      show(await work());
      setMessage({ kind: "success", text: done });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: said(e, "That didn't work. Please try again.") });
      return false;
    } finally {
      setBusy(false);
    }
  }
  const applying = !v.practice && !v.canResume && (v.status === null || ["unpaid", "requested", "needs_info", "turned_down", "canceled"].includes(v.status));
  const paying = !v.free && (v.status === null || ["unpaid", "turned_down", "canceled"].includes(v.status));
  const blocked = applying && paying && v.needsPlan ? "plan" : applying && v.needsBooking && v.status !== "requested" && v.status !== "needs_info" ? "booking" : null;

  async function send(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const problem = applicationProblem(form) ?? (!over ? "Choose what happens when the month's texts are used up." : paying && !agree ? "Tick that you agree to the price." : null);
    if (problem) return setMessage({ kind: "error", text: problem });
    setBusy(true);
    try {
      const r = await texting.ask(business!.id, form, over!);
      if (r.url) {
        window.location.assign(r.url);
        return;
      }
      show(r);
      setMessage({ kind: "success", text: "Saved. We'll email you when your application goes in." });
    } catch (err) {
      setMessage({ kind: "error", text: said(err, "Could not send it. Please try again.") });
    }
    setBusy(false);
  }

  const overChoice = (
    <fieldset className="stack">
      <legend className="legend">When the month's {v.included} texts are used up</legend>
      <div className="choice-list">
        <label className="choice">
          <input type="radio" name="over-limit" checked={over === "stop"} onChange={() => setOver("stop")} />
          <span>
            Stop texting until next month
            <span className="hint">Reminder emails still go out. Your texting price stays the same.</span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name="over-limit" checked={over === "pay"} onChange={() => setOver("pay")} />
          <span>
            Keep texting, for {P.textingExtraCents} cents a text
            <span className="hint">For example, 100 more texts are {formatCents(100 * P.textingExtraCents)}. They're billed after the month ends.</span>
          </span>
        </label>
      </div>
      <p className="hint" style={{ margin: "0.5rem 0 0" }}>We email you when most of the month's texts are used, and when they all are. A text longer than 160 characters counts as more than one.</p>
    </fieldset>
  );

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Appointment reminders by text, from your business's own number.">Texting</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <Status v={v} />
      {v.practice && <Alert kind="info">The practice business can't send texts.</Alert>}

      {v.status === "on" && (
        <section className="card stack" aria-labelledby="tx-month">
          <h2 id="tx-month">This month</h2>
          <p style={{ margin: 0 }}>
            <strong>
              {v.used.toLocaleString()} {v.free ? (v.used === 1 ? "text" : "texts") : `of ${v.included} texts`}
            </strong>{" "}
            sent.
            {!v.free && v.used >= v.included && (v.overLimit === "pay" ? ` ${(v.used - v.included).toLocaleString()} extra so far: ${formatCents((v.used - v.included) * P.textingExtraCents)}.` : " Texts start again on the 1st. Reminder emails still go out.")}
          </p>
          {!v.remindersOn && (
            <Alert kind="info">
              Reminder texts are turned off. Turn them on in <Link to="/email">Email and reminders</Link>.
            </Alert>
          )}
        </section>
      )}

      {!v.free && !v.practice && v.status !== "on" && v.status !== "submitted" && (
        <section className="card stack" aria-labelledby="tx-price">
          <h2 id="tx-price">What it costs</h2>
          <ul style={{ margin: 0 }}>
            <li>{formatCents(P.textingSetupCents)} once, to register your number with the phone carriers. If they won't approve it, we refund it.</li>
            <li>
              {formatCents(P.textingCents)} a month with {v.included} texts, starting the day your number is approved{v.onTrial ? " (or when your free trial ends, if that's later)" : ""}.
              {v.yearly ? ` You pay for the year, so it's ${formatCents(P.textingCents * P.yearPaidMonths)} a year, for the part of the year that's left.` : ""}
            </li>
            <li>Past {v.included} texts, you choose: {P.textingExtraCents} cents a text, or stop until next month.</li>
          </ul>
          <p className="hint" style={{ margin: 0 }}>Plus any sales tax that applies. Turn it off any time.</p>
        </section>
      )}

      {!v.free && v.status !== "on" && v.status !== "submitted" && (
        <p style={{ margin: 0 }}>
          Free instead: <Link to="/schedule/text-reminders">text reminders by hand</Link> from your own phone, one tap for each client.
        </p>
      )}

      {blocked === "plan" && (
        <Alert kind="info">
          Texting is added to your plan, so <Link to="/plan">subscribe to a plan</Link> first.
        </Alert>
      )}
      {blocked === "booking" && (
        <Alert kind="info">
          The phone carriers check that clients can agree to texts on your booking page, so <Link to="/online-booking">turn on online booking</Link> first.
        </Alert>
      )}

      {applying && !blocked && (
        <form className="card stack" noValidate aria-labelledby="tx-form" onSubmit={send}>
          <h2 id="tx-form">{v.status === "requested" || v.status === "needs_info" ? "Your application" : "Ask for texting"}</h2>
          <p style={{ margin: 0 }}>
            Phone carriers want to know who each number belongs to. Give the details exactly as they are on your tax and business papers: a small difference is the usual reason for a no. They go to Amazon Web Services and the phone carriers.
          </p>
          <div className="field">
            <label htmlFor="tx-type">Kind of business</label>
            <select id="tx-type" value={form.businessType} onChange={(e) => setForm({ ...form, businessType: e.target.value as TextingApplication["businessType"], ...(e.target.value === "sole" ? { ein: "" } : {}) })}>
              <option value="sole">Sole proprietor (just you, no company)</option>
              <option value="company">Company (LLC, corporation or partnership)</option>
              <option value="nonprofit">Nonprofit</option>
            </select>
          </div>
          <Field label="Legal name" hint={form.businessType === "sole" ? "Your own full name, as on your tax return." : "As on the company's papers, with LLC or Inc. if it has it."} autoComplete="off" maxLength={120} value={form.legalName} onChange={set("legalName")} />
          {form.businessType !== "sole" && <Field label="EIN" hint="Like 12-3456789. Never a Social Security number." inputMode="numeric" autoComplete="off" maxLength={10} value={form.ein} onChange={set("ein")} />}
          <Field label="Website" hint="Your own website, or your booking page's address." type="url" inputMode="url" autoComplete="url" maxLength={120} value={form.website} onChange={set("website")} />
          <Field label="Street address" hint="Where the business is, not a PO box." autoComplete="address-line1" maxLength={120} value={form.address1} onChange={set("address1")} />
          <Field label="Suite or unit (optional)" autoComplete="address-line2" maxLength={120} value={form.address2} onChange={set("address2")} />
          <div className="row">
            <Field label="City" autoComplete="address-level2" maxLength={120} value={form.city} onChange={set("city")} />
            <div className="field">
              <label htmlFor="tx-state">State</label>
              <select id="tx-state" autoComplete="address-level1" value={form.state} onChange={set("state")}>
                <option value="">Choose…</option>
                {US_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <Field label="ZIP code" inputMode="numeric" autoComplete="postal-code" maxLength={10} value={form.zip} onChange={set("zip")} />
          </div>
          <div className="row">
            <Field label="Contact's first name" autoComplete="given-name" maxLength={120} value={form.firstName} onChange={set("firstName")} />
            <Field label="Contact's last name" autoComplete="family-name" maxLength={120} value={form.lastName} onChange={set("lastName")} />
          </div>
          <Field label="Contact's email" type="email" autoComplete="email" maxLength={120} value={form.email} onChange={set("email")} />
          <Field label="Contact's phone" type="tel" autoComplete="tel" maxLength={120} value={form.phone} onChange={set("phone")} />
          {overChoice}
          {paying && (
            <label className="choice">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>
                I agree to {formatCents(P.textingSetupCents)} today and {v.yearly ? `${formatCents(P.textingCents * P.yearPaidMonths)} a year` : `${formatCents(P.textingCents)} a month`} from the day my number is approved, as in the <Link to="/terms">subscription terms</Link>.
              </span>
            </label>
          )}
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "One moment…" : paying ? `Continue to pay ${formatCents(P.textingSetupCents)}` : v.status === "needs_info" ? "Send my answer" : v.status === "requested" ? "Save changes" : "Ask for texting"}
          </button>
        </form>
      )}

      {(v.status === "submitted" || v.status === "on") && !v.free && (
        <form
          className="card stack"
          aria-label="When the month's texts are used up"
          onSubmit={(e) => {
            e.preventDefault();
            if (over) void run(() => texting.overLimit(business.id, over), "Saved.");
          }}
        >
          {overChoice}
          <button className="btn" type="submit" disabled={busy || over === v.overLimit}>
            Save
          </button>
        </form>
      )}

      {v.canResume && (
        <section className="card stack" aria-labelledby="tx-resume">
          <h2 id="tx-resume">Turn it back on</h2>
          <p style={{ margin: 0 }}>
            Your texting number is still yours for now, so there's no setup charge.{!v.free && ` It's ${v.yearly ? `${formatCents(P.textingCents * P.yearPaidMonths)} a year` : `${formatCents(P.textingCents)} a month`} again once it's approved, or from today if it already was.`}
          </p>
          <button className="btn" type="button" disabled={busy} onClick={() => void run(() => texting.resume(business.id), "Texting is back on.")}>
            Turn texting back on
          </button>
        </section>
      )}

      {v.status && !["turned_down", "canceled"].includes(v.status) && (
        <section className="card stack" aria-labelledby="tx-off">
          <h2 id="tx-off">{v.status === "on" ? "Turn texting off" : "Cancel my request"}</h2>
          <p style={{ margin: 0 }}>
            {v.status === "on"
              ? `Texts stop right away. Reminder emails still go out.${v.free ? "" : " The part you've paid for and not used comes off your next bill. After a while your number is given up, and starting again means a new setup charge and approval."}`
              : v.free || !v.setupPaid
                ? "Nothing is charged."
                : v.sent
                  ? `Your application is already with the phone carriers, so the ${formatCents(P.textingSetupCents)} isn't refunded.`
                  : `Your application hasn't gone in yet, so the ${formatCents(P.textingSetupCents)} is refunded.`}
          </p>
          {stopping ? (
            <div className="row">
              <button className="btn btn-danger" type="button" disabled={busy} onClick={() => void run(() => texting.cancel(business.id), v.status === "on" ? "Texting is off." : "Your request is canceled.").then(() => setStopping(false))}>
                {v.status === "on" ? "Yes, turn it off" : "Yes, cancel it"}
              </button>
              <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => setStopping(false)}>
                Keep it
              </button>
            </div>
          ) : (
            <button className="btn btn-secondary" type="button" onClick={() => setStopping(true)}>
              {v.status === "on" ? "Turn texting off" : "Cancel my request"}
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function Status({ v }: { v: TextingView }) {
  if (!v.status || v.status === "unpaid") return null;
  const [title, text] = {
    requested: ["We're getting your application ready", "We check it, get your number and send it to the phone carriers. We'll email you when it goes in."],
    submitted: ["With the phone carriers", "This can take from a few days to a few weeks. Clients can already agree to texts when they book. Please keep online booking on, and tell us before you change your website, address or phone number."],
    needs_info: ["We need something from you", v.note ?? "Please check your application below."],
    on: ["Texting is on", "Clients who agreed to texts get their appointment reminders by text."],
    turned_down: ["Your application wasn't approved", `${v.note ?? "The phone carriers said no."}${v.setupRefunded ? ` Your ${formatCents(P.textingSetupCents)} was refunded.` : ""}`],
    canceled: ["Texting is off", v.setupRefunded ? `Your ${formatCents(P.textingSetupCents)} was refunded.` : "Reminder emails still go out."],
  }[v.status];
  return (
    <section className="card stack" aria-labelledby="tx-status">
      <h2 id="tx-status">{title}</h2>
      <p style={{ margin: 0, whiteSpace: "pre-line" }}>{text}</p>
    </section>
  );
}
