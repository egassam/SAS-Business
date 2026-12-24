import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { formatCents, formatMinute, reachBy, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { Field } from "../components/Field";
import { EmailChange, OwedSection, PortalReceipt, type Owed } from "../components/PortalExtras";
import { PortalClasses } from "../components/PortalClasses";
import { PortalGifts } from "../components/PortalGifts";
import { PortalMembership } from "../components/PortalMembership";
import { PortalLessons } from "../components/PortalLessons";
import { PortalLevels } from "../components/PortalLevels";
import { PortalTraining } from "../components/PortalTraining";
import { PortalWorkouts } from "../components/PortalWorkouts";
import { PortalStatement, StatementForm, type StatementAsk } from "../components/PortalStatement";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError, type BrandPalette } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";

interface PortalInfo {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  bookingPath: string | null;
  classesPath: string | null;
  joinPath: string | null;
  giftsPath: string | null;
}

interface Visit {
  appointmentId: string;
  clientId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  service: string;
  staffName: string;
  clientName: string;
  canChange: boolean;
  /** Where the job is, when the business comes to the client. */
  address?: string | null;
  /** By phone or video. */
  remote?: boolean;
}

interface PortalClient {
  id: string;
  name: string;
  phone: string;
  email: string;
  emailReminders: boolean;
  marketingEmails: boolean;
  /** A student whose parent is the contact. */
  parentId?: string | null;
}

interface Me {
  clients: PortalClient[];
  upcoming: Visit[];
  past: Visit[];
  statements: boolean;
  forms: Array<{ clientId: string; clientName: string; kinds: string[] }>;
  receipts: Array<{ id: string; number: number; date: string; totalCents: number; refundedCents: number; items: string[]; clientName: string }>;
  owed: Owed;
}

const FORM_NAMES: Record<string, string> = { insurance: "Insurance", health_history: "Health history", consent: "Consent", training_consent: "Personal training consent", training: "Personal training form", beauty: "Beauty form and consent" };

/** Where the visit and forms pages offer a way back to. */
export const PORTAL_RETURN_KEY = "sas-portal-return";

/** The client portal: a business's clients sign in with an emailed code to see their visits, forms and receipts. */
export function PortalPage() {
  const { slug } = useParams();
  const [info, setInfo] = useState<PortalInfo | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    try {
      setMe(await api<Me>(`/api/portal/${slug}/me`));
    } catch (err) {
      setMe(null);
      if (err instanceof ApiError && err.status !== 401) setError(err.message);
    } finally {
      setChecked(true);
    }
  }, [slug]);

  useEffect(() => {
    document.title = "Client portal";
    api<PortalInfo>(`/api/portal/${slug}`)
      .then((r) => {
        setInfo(r);
        document.title = `${r.business}: client portal`;
        return loadMe();
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "This client portal isn't available."));
  }, [slug, loadMe]);

  /** Any request that finds the session ended goes back to sign-in. */
  function signedOut(err: unknown): boolean {
    if (err instanceof ApiError && err.status === 401) {
      setMe(null);
      setNotice("You were signed out after 30 minutes without activity. Please sign in again.");
      return true;
    }
    return false;
  }

  if (!info) {
    return <main className="booking" id="main">{error ? <Alert kind="error">{error}</Alert> : <p role="status">Loading…</p>}</main>;
  }

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>{info.business}</h1>
        <p className="muted">Client portal</p>
      </header>
      {!checked ? (
        <p role="status">Loading…</p>
      ) : me ? (
        <Signed
          slug={slug!}
          info={info}
          me={me}
          reload={loadMe}
          signedOut={signedOut}
          onSignOut={async () => {
            await api(`/api/portal/${slug}/logout`, { body: {} }).catch(() => {});
            setMe(null);
            setNotice("You're signed out.");
          }}
        />
      ) : (
        <SignIn slug={slug!} info={info} notice={notice} onSignedIn={loadMe} />
      )}
      <PoweredBy />
    </main>
  );
}

function SignIn({ slug, info, notice, onSignedIn }: { slug: string; info: PortalInfo; notice: string | null; onSignedIn: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setEmailError("Enter your email address, like name@example.com.");
    setEmailError(undefined);
    setBusy(true);
    try {
      const r = await api<{ sentTo: string }>(`/api/portal/${slug}/code`, { body: { email: email.trim() } });
      setSentTo(r.sentTo);
      setCode("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The code wasn't sent. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signIn(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api(`/api/portal/${slug}/login`, { body: { email: email.trim(), code } });
      await onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="portal-signin-title">
      <h2 id="portal-signin-title">Sign in</h2>
      {notice && <Alert kind="info">{notice}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {!sentTo ? (
        <form key="email" className="stack" onSubmit={sendCode} noValidate>
          <p>See your appointments and receipts, pay what you owe, fill in forms and choose which emails you get. Use the email address {info.business} has for you.</p>
          <Field label="Email" type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={emailError} />
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Sending…" : "Email me a code"}
          </button>
        </form>
      ) : (
        <form key="code" className="stack" onSubmit={signIn} noValidate>
          <p role="status">
            If {sentTo} is the email {info.business} has for you, we've sent a 6-digit code. It works for 10 minutes. Check your spam folder if it isn't there.
          </p>
          <Field
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
          <button className="btn btn-block" type="submit" disabled={busy || code.length !== 6}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <div className="row">
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => sendCode()}>
              Send a new code
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => { setSentTo(null); setError(null); }}>
              Use a different email
            </button>
          </div>
        </form>
      )}
      {info.phone && <p className="hint">No code arriving? {ReachBy(info.phoneVia, info.phone)}.</p>}
    </section>
  );
}

function Signed(props: { slug: string; info: PortalInfo; me: Me; reload: () => Promise<void>; signedOut: (err: unknown) => boolean; onSignOut: () => void }) {
  const { slug, info, me } = props;
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [statement, setStatement] = useState<StatementAsk | null>(null);
  const [finishing, setFinishing] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const several = me.clients.length > 1;
  const firstNames = new Intl.ListFormat("en-US").format(me.clients.map((c) => c.name.split(" ")[0]!));
  const contact = info.phone ? reachBy(info.phoneVia, info.phone) : "contact us";

  useEffect(() => {
    if (!receipt && !statement) headingRef.current?.focus();
  }, [receipt, statement]);

  // Back from a bank's check that opened another page: finish the fee payment.
  useEffect(() => {
    const attempt = new URLSearchParams(window.location.search).get("feePayment");
    if (!attempt || !/^[0-9a-f-]{36}$/.test(attempt)) return;
    window.history.replaceState(null, "", window.location.pathname);
    api<{ status: string; receiptId?: string; message?: string }>(`/api/portal/${slug}/fees/${attempt}/finish`, { body: {} })
      .then(async (r) => {
        if (r.status === "paid") {
          setFinishing("Thank you! Your payment went through. A receipt is on its way by email.");
          await props.reload();
        } else if (r.status === "pending" && r.message) {
          setFinishing(r.message);
          await props.reload();
        } else setError(r.message ?? "The payment isn't finished yet. Reload this page in a few minutes.");
      })
      .catch((err) => {
        if (!props.signedOut(err)) setError(err instanceof ApiError ? err.message : "Couldn't finish the payment.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  if (statement) return <PortalStatement slug={slug} ask={statement} onBack={() => setStatement(null)} signedOut={props.signedOut} />;
  if (receipt) return <PortalReceipt slug={slug} receiptId={receipt} onBack={() => setReceipt(null)} signedOut={props.signedOut} />;

  async function go(path: string, body: object, page: "visit" | "intake") {
    setError(null);
    try {
      const r = await api<{ token: string }>(`/api/portal/${slug}/${path}`, { body });
      sessionStorage.setItem(PORTAL_RETURN_KEY, `/portal/${slug}`);
      // The token goes after "#", so it never reaches a server log.
      window.location.assign(`/${page}#${r.token}`);
    } catch (err) {
      if (!props.signedOut(err)) setError(err instanceof ApiError ? err.message : "That didn't work. Please try again.");
    }
  }

  const visitLine = (v: Visit) => (
    <>
      <strong style={{ display: "block" }}>
        {longDate(v.date)} at {formatMinute(v.startMinute)}
      </strong>
      <span className="hint" style={{ display: "block" }}>
        {v.service} with {v.staffName}
        {several && ` · for ${v.clientName}`}
      </span>
    </>
  );

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 ref={headingRef} tabIndex={-1}>
          Hello, {firstNames}
        </h2>
        <button className="btn btn-secondary" type="button" onClick={props.onSignOut}>
          Sign out
        </button>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {finishing && <Alert kind="success">{finishing}</Alert>}

      <OwedSection slug={slug} owed={me.owed} several={several} contact={contact} signedOut={props.signedOut} reload={props.reload} onReceipt={setReceipt} returnKey={PORTAL_RETURN_KEY} />

      <section className="card stack" aria-labelledby="upcoming-title">
        <h2 id="upcoming-title">Upcoming appointments</h2>
        {me.upcoming.length === 0 ? (
          <p className="muted">No upcoming appointments.</p>
        ) : (
          <ul className="visit-list">
            {me.upcoming.map((v) => (
              <li key={`${v.appointmentId}:${v.date}`} className="stack">
                <div>{visitLine(v)}</div>
                {v.address && <div className="hint" style={{ overflowWrap: "anywhere" }}>At {v.address}</div>}
                {v.remote && <div className="hint">By phone or video</div>}
                {v.canChange ? (
                  <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => go("visit-link", { appointmentId: v.appointmentId, date: v.date }, "visit")}>
                    Change or cancel<span className="visually-hidden">{` the appointment on ${longDate(v.date)} at ${formatMinute(v.startMinute)}`}</span>
                  </button>
                ) : (
                  <span className="hint">Less than 24 hours away. To change it, {info.phone ? reachBy(info.phoneVia, info.phone) : "contact us"}.</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {info.bookingPath ? (
          <a className="btn" href={info.bookingPath} style={{ justifySelf: "start" }}>
            Book an appointment
          </a>
        ) : (
          <p className="hint">Online booking isn't open yet{info.phone ? `. To book, ${reachBy(info.phoneVia, info.phone)}.` : "."}</p>
        )}
        {(info.classesPath || info.joinPath) && (
          <div className="row">
            {info.classesPath && (
              <a className="btn btn-secondary" href={info.classesPath}>
                Book a class
              </a>
            )}
            {info.joinPath && (
              <a className="btn btn-secondary" href={info.joinPath}>
                See memberships
              </a>
            )}
          </div>
        )}
      </section>

      <PortalMembership slug={slug} signedOut={props.signedOut} />

      <PortalClasses slug={slug} business={info.business} signedOut={props.signedOut} />

      <PortalLessons slug={slug} signedOut={props.signedOut} />
      <PortalLevels slug={slug} signedOut={props.signedOut} />

      <PortalTraining slug={slug} signedOut={props.signedOut} />

      <PortalWorkouts slug={slug} signedOut={props.signedOut} />

      <PortalGifts slug={slug} buyPath={info.giftsPath} several={several} clients={me.clients} signedOut={props.signedOut} />

      {me.forms.length > 0 && (
        <section className="card stack" aria-labelledby="forms-title">
          <h2 id="forms-title">Forms to fill in</h2>
          {me.forms.map((f) => (
            <div key={f.clientId} className="stack">
              <p>
                {several && <strong>{f.clientName}: </strong>}
                {new Intl.ListFormat("en-US").format(f.kinds.map((k) => FORM_NAMES[k] ?? k))}
              </p>
              <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => go("forms-link", { clientId: f.clientId }, "intake")}>
                Fill in forms{several && <span className="visually-hidden">{` for ${f.clientName}`}</span>}
              </button>
            </div>
          ))}
        </section>
      )}

      <EmailChange slug={slug} email={me.clients[0]!.email} several={several} signedOut={props.signedOut} onChanged={props.reload} />

      {me.clients.map((c) => (
        <ContactCard key={c.id} slug={slug} client={c} several={several} signedOut={props.signedOut} onSaved={props.reload} />
      ))}

      <section className="card stack" aria-labelledby="past-title">
        <h2 id="past-title">Past appointments</h2>
        {me.past.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <ul className="visit-list">
            {me.past.map((v) => (
              <li key={`${v.appointmentId}:${v.date}`}>
                {visitLine(v)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card stack" aria-labelledby="receipts-title">
        <h2 id="receipts-title">Receipts</h2>
        {me.receipts.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <ul className="visit-list">
            {me.receipts.map((r) => (
              <li key={r.id} className="stack">
                <div>
                  <strong style={{ display: "block" }}>
                    {shortDate(r.date)} · {formatCents(r.totalCents)}
                    {r.refundedCents > 0 && ` (${formatCents(r.refundedCents)} refunded)`}
                  </strong>
                  <span className="hint" style={{ display: "block", overflowWrap: "anywhere" }}>
                    Receipt #{r.number}
                    {r.items.length > 0 && `: ${r.items.join(", ")}`}
                    {several && ` · ${r.clientName}`}
                  </span>
                </div>
                <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setReceipt(r.id)}>
                  View, print or email<span className="visually-hidden">{` receipt number ${r.number}`}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {me.statements && <StatementForm clients={me.clients.map((c) => ({ id: c.id, name: c.name }))} onShow={setStatement} />}
    </div>
  );
}

function ContactCard(props: { slug: string; client: PortalClient; several: boolean; signedOut: (err: unknown) => boolean; onSaved: () => Promise<void> }) {
  const { client } = props;
  const [phone, setPhone] = useState(client.phone);
  const [reminders, setReminders] = useState(client.emailReminders);
  const [marketing, setMarketing] = useState(client.marketingEmails);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const titleId = `contact-${client.id}`;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await api(`/api/portal/${props.slug}/contact`, { method: "PUT", body: { clientId: client.id, ...(client.parentId ? {} : { phone }), emailReminders: reminders, marketingEmails: marketing } });
      setMessage({ kind: "success", text: "Saved." });
      await props.onSaved();
    } catch (err) {
      if (!props.signedOut(err)) setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Couldn't save. Please try again." });
    }
  }

  return (
    <form className="card stack" onSubmit={save} noValidate aria-labelledby={titleId}>
      <h2 id={titleId}>{props.several ? `${client.name}: contact and emails` : "Your contact details and emails"}</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {/* A student uses their parent's phone and email: changed once, on the parent's own card. */}
      {!client.parentId && <Field label={props.several ? `${client.name}'s phone` : "Phone"} type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
      <label className="choice">
        <input type="checkbox" checked={reminders} onChange={(e) => setReminders(e.target.checked)} />
        <span>
          <strong>Appointment reminders by email</strong>
        </span>
      </label>
      <label className="choice">
        <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
        <span>
          <strong>Specials and news by email</strong>
        </span>
      </label>
      <button className="btn" type="submit" style={{ justifySelf: "start" }}>
        Save{props.several && <span className="visually-hidden">{` for ${client.name}`}</span>}
      </button>
    </form>
  );
}
