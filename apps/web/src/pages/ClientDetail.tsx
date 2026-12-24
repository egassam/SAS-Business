import { ClientVisits } from "../components/ClientVisits";
import { ClientPortalInvite } from "../components/ClientPortalInvite";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { MONEY_METHODS, PAYMENT_METHOD_LABELS, formatCents, parseDollars } from "@sas/core";
import { ClientBalance } from "../components/ClientBalance";
import { ClientExtras } from "../components/ClientExtras";
import { ClientReviewRequest } from "../components/ClientReviewRequest";
import { ClientContact } from "../components/ClientContact";
import { ClientCredit } from "../components/ClientCredit";
import { ClientPrices } from "../components/ClientPrices";
import { ClientMonthlyBilling } from "../components/ClientMonthlyBilling";
import { ClientMerge } from "../components/ClientMerge";
import { ClientMembership } from "../components/ClientMembership";
import { Field } from "../components/Field";
import { balancesChanged, feeName, fees as feesApi, packages as packagesApi, type ClientPackage, type PackageType } from "../lib/pos";
import { Link, useNavigate, useParams } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, shortDate } from "../lib/dates";
import { notes, type ClientDetail as Detail } from "../lib/notes";
import { InsuranceCheck } from "../components/InsuranceCheck";
import { IntakeSection } from "../components/IntakeSection";
import { training } from "../lib/training";
import { ViewAsClient } from "../components/ViewAsClient";
import { TeamNotes } from "../components/TeamNotes";
import { ClientTrainers } from "../components/ClientTrainers";
import { ClientAddresses } from "../components/ClientAddresses";
import { ClientFamily } from "../components/ClientFamily";
import { ClientPatchTest } from "../components/ClientPatchTest";
import { StudentLessons } from "../components/StudentLessons";
import { ClientLevels } from "../components/ClientLevels";
import { ClientSharing } from "../components/ClientSharing";
import { emergency } from "../lib/emergency";
import { scheduling, type Service } from "../lib/scheduling";

/** One client: contact details and their SOAP notes. */
export function ClientDetail() {
  const { clientId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [client, setClient] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [merged, setMerged] = useState<string | null>(null);
  const [version, setVersion] = useState(0); // a merge brings in visits, credit and more: every section loads again

  useEffect(() => {
    if (business && clientId) notes.client(business.id, clientId).then(setClient).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load."));
  }, [business, clientId, version]);

  /** Contact details can change with the family; the sections and their messages stay. */
  const reload = () => void (business && clientId && notes.client(business.id, clientId).then(setClient).catch(() => {}));

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !client) return <p role="status">Loading…</p>;
  const canSeeMoney = business.permissions.includes("sales:write") || business.permissions.includes("finance:read");
  const canWrite = business.permissions.includes("notes:write");

  async function newVisitForm() {
    try {
      navigate(`/training-visits/${await training.start(business!.id, { clientId: client!.id })}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start a form.");
    }
  }

  async function newNote() {
    try {
      const r = await api<{ id: string }>(`/api/businesses/${business!.id}/notes`, { body: { clientId: client!.id } });
      navigate(`/notes/${r.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start a note.");
    }
  }

  return (
    <div className="stack client-page" key={version}>
      <PageTitle sub={[client.phone, client.email].filter(Boolean).join(" · ") || undefined}>{client.name}</PageTitle>
      {client.emergency && (
        <section className="card stack emergency-banner" aria-labelledby="emergency-banner-title">
          <h2 id="emergency-banner-title">Emergency access</h2>
          <p style={{ margin: 0 }}>
            This client isn't yours. Their record is open to you until {new Date(client.emergency.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Everything you
            open is recorded, and the owner reviews it.
          </p>
          <div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={async () => {
                try {
                  await emergency.end(business.id, client.emergency!.id);
                  navigate("/clients");
                } catch (e) {
                  setError(e instanceof ApiError ? e.message : "Couldn't end emergency access.");
                }
              }}
            >
              End emergency access
            </button>
          </div>
        </section>
      )}
      {business.plan?.status === "practice" && <ViewAsClient businessId={business.id} client={client} />}
      <ClientContact
        businessId={business.id}
        clientId={client.id}
        contact={{ name: client.name, phone: client.phone ?? "", email: client.email ?? "" }}
        canEdit={business.permissions.includes("phi:write")}
        onSaved={(c) => setClient({ ...client, ...c })}
      />
      {business.permissions.includes("phi:read") && !business.menuOff.includes("job_addresses") && (
        <ClientAddresses key={`addresses-${client.id}`} businessId={business.id} clientId={client.id} canEdit={business.permissions.includes("phi:write")} />
      )}
      {business.permissions.includes("phi:read") && (
        <ClientFamily
          key={`family-${client.id}`}
          businessId={business.id}
          clientId={client.id}
          clientName={client.name}
          canEdit={business.permissions.includes("phi:write")}
          offer={!business.menuOff.includes("lessons") || !business.menuOff.includes("levels")}
          onChanged={reload}
        />
      )}
      {canSeeMoney && (
        <ClientBalance
          businessId={business.id}
          clientId={client.id}
          clientName={client.name}
          canSeeInvoices={!client.limited && business.permissions.includes("finance:read") && business.permissions.includes("phi:read")}
        />
      )}
      {client.email && business.permissions.includes("phi:write") && (
        <label className="choice">
          <input
            type="checkbox"
            checked={client.emailReminders}
            onChange={async (e) => {
              const enabled = e.target.checked;
              await api(`/api/businesses/${business.id}/clients/${client.id}/reminders`, { method: "PUT", body: { enabled } });
              setClient({ ...client, emailReminders: enabled });
            }}
          />
          <span>
            <strong>Email appointment reminders</strong>
            <span className="hint">Sent to {client.email} when reminders are turned on.</span>
          </span>
        </label>
      )}
      {client.phone && business.permissions.includes("phi:write") && (
        <label className="choice">
          <input
            type="checkbox"
            checked={client.textOk}
            aria-describedby="text-ok-hint"
            onChange={async (e) => {
              const ok = e.target.checked;
              setClient({ ...client, textOk: ok });
              try {
                await api(`/api/businesses/${business.id}/clients/${client.id}/texts`, { method: "PUT", body: { ok } });
              } catch {
                setClient({ ...client, textOk: !ok });
              }
            }}
          />
          <span>
            <strong>Text appointment reminders</strong>
            <span className="hint" id="text-ok-hint">
              Tick only after {client.name.split(" ")[0]} says yes to texts at {client.phone}. Sent when reminder texts are on (More, Email and reminders). If they reply STOP, this turns off.
            </span>
          </span>
        </label>
      )}
      {client.email && business.permissions.includes("phi:write") && (
        <label className="choice">
          <input
            type="checkbox"
            checked={client.marketingEmails}
            onChange={async (e) => {
              const enabled = e.target.checked;
              await api(`/api/businesses/${business.id}/clients/${client.id}/marketing`, { method: "PUT", body: { enabled } });
              setClient({ ...client, marketingEmails: enabled });
            }}
          />
          <span>
            <strong>Specials and news by email</strong>
            <span className="hint">Turn off if they asked not to get these (for example, they replied "unsubscribe").</span>
          </span>
        </label>
      )}
      {business.permissions.includes("phi:write") && (
        <label className="choice">
          <input
            type="checkbox"
            checked={client.multiBooking}
            aria-describedby="multi-booking-hint"
            onChange={async (e) => {
              const enabled = e.target.checked;
              setClient({ ...client, multiBooking: enabled });
              try {
                await api(`/api/businesses/${business.id}/clients/${client.id}/multi-booking`, { method: "PUT", body: { enabled } });
              } catch {
                setClient({ ...client, multiBooking: !enabled });
              }
            }}
          />
          <span>
            <strong>Organization: can be booked more than once at the same time</strong>
            <span className="hint" id="multi-booking-hint">
              For a team or company (several people at once). Your team can book it at overlapping times, each visit with a different staff member. Online booking keeps the
              usual rule.
            </span>
          </span>
        </label>
      )}
      {business.permissions.includes("phi:read") && (
        <ClientPortalInvite businessId={business.id} clientId={client.id} clientName={client.name} email={client.email ?? ""} canSend={business.permissions.includes("phi:write")} />
      )}
      <ClientExtras
        businessId={business.id}
        clientId={client.id}
        clientName={client.name}
        birthday={client.birthday}
        birthDate={client.birthDate}
        onBirthDateCleared={() => setClient({ ...client, birthDate: "" })}
        referredBy={client.referredBy}
        canEdit={business.permissions.includes("phi:write")}
        onSaved={(v) => setClient({ ...client, ...v })}
      />
      {business.permissions.includes("phi:read") && (
        <ClientReviewRequest key={`review-${version}`} businessId={business.id} clientId={client.id} clientName={client.name} canEdit={business.permissions.includes("phi:write")} />
      )}
      {business.permissions.includes("schedule:write") && !business.menuOff.includes("insurance") && <InsuranceCheck businessId={business.id} clientId={client.id} />}
      {business.permissions.includes("phi:read") && (
        <IntakeSection businessId={business.id} clientId={client.id} hasEmail={Boolean(client.email)} canTake={business.permissions.includes("schedule:write")} />
      )}
      {business.permissions.includes("phi:read") && !business.menuOff.includes("beauty") && (
        <ClientPatchTest businessId={business.id} clientId={client.id} clientName={client.name} canSet={business.permissions.includes("phi:write") && !client.limited} />
      )}
      {business.permissions.includes("phi:read") && !business.menuOff.includes("levels") && (
        <ClientLevels businessId={business.id} clientId={client.id} clientName={client.name} canSet={business.permissions.includes("phi:write")} />
      )}
      {business.permissions.includes("phi:read") && !business.menuOff.includes("lessons") && (
        <StudentLessons key={`lessons-${client.id}`} businessId={business.id} clientId={client.id} canMark={business.permissions.includes("schedule:write")} hideEmpty />
      )}
      <ClientSharing businessId={business.id} clientId={client.id} clientName={client.name} />
      {business.permissions.includes("notes:write") && !business.menuOff.includes("workouts") && <ClientTrainers businessId={business.id} clientId={client.id} clientName={client.name} />}
      {business.permissions.includes("notes:write") && !business.menuOff.includes("workouts") && <TeamNotes businessId={business.id} clientId={client.id} first={client.name.split(" ")[0]!} />}
      {business.permissions.includes("schedule:read") && (
        <section className="card stack" aria-labelledby="client-visits-title">
          <h2 id="client-visits-title" style={{ margin: 0 }}>
            Visits
          </h2>
          <ClientVisits key={version} businessId={business.id} clientId={client.id} clientName={client.name} />
        </section>
      )}
      <section className="stack" aria-labelledby="attendance-title">
        <h2 id="attendance-title">No-shows and late cancellations</h2>
        {client.noShows.length === 0 && client.lateCancels.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul>
            <li>
              <strong>No-shows: {client.noShows.length}</strong>
              {client.noShows.length > 0 && ` (${client.noShows.slice(0, 5).map(shortDate).join(", ")}${client.noShows.length > 5 ? ", …" : ""})`}
            </li>
            <li>
              <strong>Late cancellations: {client.lateCancels.length}</strong>
              {client.lateCancels.length > 0 && ` (${client.lateCancels.slice(0, 5).map(shortDate).join(", ")}${client.lateCancels.length > 5 ? ", …" : ""})`}
            </li>
          </ul>
        )}
        {canSeeMoney && client.fees.length > 0 && (
          <ul className="visit-list" aria-label="Fees">
            {client.fees.map((f) => (
              <li key={f.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  {feeName(f.kind)}, {shortDate(f.date)}: {formatCents(f.cents)}{" "}
                  <span className={f.status === "owed" ? "badge badge-warn" : "badge"}>{f.status === "owed" ? "Owed" : f.status === "paid" ? "Paid" : f.status === "invoiced" ? "On an invoice" : "Waived"}</span>
                </span>
                {f.status === "owed" && business.permissions.includes("sales:write") && (
                  <span className="row">
                    <Link className="btn btn-secondary" to={`/checkout?clientId=${client.id}&fee=${f.id}`}>
                      Charge <span className="visually-hidden">{`${feeName(f.kind).toLowerCase()} from ${shortDate(f.date)}`}</span>
                    </Link>
                    <button
                      className="btn btn-secondary"
                      onClick={async () => {
                        await feesApi.waive(business.id, f.id).catch(() => {});
                        setClient({ ...client, fees: client.fees.map((x) => (x.id === f.id ? { ...x, status: "waived" } : x)) });
                        balancesChanged();
                      }}
                    >
                      Waive <span className="visually-hidden">{`${feeName(f.kind).toLowerCase()} from ${shortDate(f.date)}`}</span>
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {canSeeMoney && <ClientMembership key={version} businessId={business.id} clientId={client.id} canSell={business.permissions.includes("sales:write")} />}
      {canSeeMoney && <ClientCredit businessId={business.id} clientId={client.id} clientName={client.name} />}
      {canSeeMoney && <ClientPrices businessId={business.id} clientId={client.id} clientName={client.name} />}
      {!client.limited && business.permissions.includes("finance:read") && business.permissions.includes("phi:read") && (
        <ClientMonthlyBilling businessId={business.id} clientId={client.id} clientName={client.name} canChange={business.permissions.includes("finance:write")} />
      )}
      {canSeeMoney && <ClientPackages on={business.modules.includes("pos")} businessId={business.id} clientId={client.id} canManage={business.permissions.includes("business:manage")} canSell={business.permissions.includes("sales:write")} />}
      {!client.limited && !business.menuOff.includes("estimates") && business.permissions.includes("finance:read") && business.permissions.includes("phi:read") && (
        <section className="card stack" aria-labelledby="client-estimates-title">
          <h2 id="client-estimates-title">Estimates</h2>
          <div className="row">
            <Link className="btn btn-secondary" to={`/estimates?client=${client.id}`}>
              See estimates
            </Link>
            {business.permissions.includes("finance:write") && (
              <Link className="btn btn-secondary" to={`/estimates/new?client=${client.id}`}>
                New estimate
              </Link>
            )}
          </div>
        </section>
      )}
      {!client.limited && business.modules.includes("accounting") && business.permissions.includes("finance:read") && business.permissions.includes("phi:read") && (
        <section className="card stack" aria-labelledby="client-invoices-title">
          <h2 id="client-invoices-title">Invoices</h2>
          <p className="hint">Bill this client or organization and get paid later, by check, bank transfer, Zelle and more.</p>
          <div className="row">
            <Link className="btn btn-secondary" to={`/invoices?client=${client.id}`}>
              See invoices
            </Link>
            {business.permissions.includes("finance:write") && (
              <Link className="btn btn-secondary" to={`/invoices/new?client=${client.id}`}>
                New invoice
              </Link>
            )}
          </div>
        </section>
      )}
      {!client.limited && canWrite && business.hipaa && !business.menuOff.includes("insurance") && (
        <section className="card stack" aria-labelledby="client-insurance-title">
          <h2 id="client-insurance-title">Insurance</h2>
          <Link className="btn btn-secondary" to={`/clients/${client.id}/insurance`} style={{ justifySelf: "start" }}>
            Insurance and claims
          </Link>
        </section>
      )}
      {client.limited && (
        <p className="hint">Front desk view: contact, visits, forms status and payments. Notes, form answers and health details are only for the client's providers.</p>
      )}
      {!client.limited && (client.comesFor.training || client.visitForms.length > 0) && (
        <section className="stack" aria-labelledby="visit-forms-title">
          <h2 id="visit-forms-title">Training visits</h2>
          {canWrite && (
            <button className="btn btn-secondary" onClick={newVisitForm} style={{ justifySelf: "start" }}>
              New visit form (not linked to a visit)
            </button>
          )}
          {client.visitForms.length === 0 ? (
            <p className="muted">No visit forms yet. Open a visit on the schedule and choose Fill in visit form.</p>
          ) : (
            <ul className="visit-list">
              {client.visitForms.map((v) => (
                <li key={v.id}>
                  <Link className="card more-link" to={`/training-visits/${v.id}`}>
                    <strong>
                      {longDate(v.date)} · {v.finished ? "Finished" : "Draft"}
                    </strong>
                    {v.preview && <span className="hint">{v.preview}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!client.limited && ((client.comesFor.other && !business.menuOff.includes("soap")) || client.notes.length > 0) && (
      <section className="stack" aria-labelledby="notes-title">
        <h2 id="notes-title">SOAP notes</h2>
        {canWrite && !business.menuOff.includes("soap") && (
          <button className="btn btn-secondary" onClick={newNote} style={{ justifySelf: "start" }}>
            New note (not linked to a visit)
          </button>
        )}
        {client.notes.length === 0 ? (
          <p className="muted">No notes yet. Open a visit on the schedule and choose Write SOAP note.</p>
        ) : (
          <ul className="visit-list">
            {client.notes.map((n) => (
              <li key={n.id}>
                <Link className="card more-link" to={`/notes/${n.id}`}>
                  <strong>
                    {longDate(n.date)} · {n.signed ? "Signed" : "Draft"}
                  </strong>
                  {n.preview && <span className="hint">{n.preview}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}
      {merged && <Alert kind="success">{merged}</Alert>}
      {!client.limited && !client.emergency && business.permissions.includes("business:manage") && (
        <ClientMerge
          businessId={business.id}
          clientId={client.id}
          clientName={client.name}
          onMerged={(m) => {
            setMerged(m);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}

function ClientPackages({ on, businessId, clientId, canManage, canSell }: { /** Point of Sale is on; off, only packages the client already has show. */ on: boolean; businessId: string; clientId: string; canManage: boolean; canSell: boolean }) {
  const [list, setList] = useState<ClientPackage[]>([]);
  const [types, setTypes] = useState<PackageType[]>([]);
  const [adding, setAdding] = useState(false);
  const [typeId, setTypeId] = useState("");
  const [name, setName] = useState("");
  const [left, setLeft] = useState("");
  const [value, setValue] = useState("");
  const [refunding, setRefunding] = useState<string | null>(null);
  const [refundMethod, setRefundMethod] = useState<(typeof MONEY_METHODS)[number]>("cash");
  const [refundText, setRefundText] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [fixing, setFixing] = useState<string | null>(null);
  const [fName, setFName] = useState("");
  const [fLeft, setFLeft] = useState("");
  const [fValue, setFValue] = useState("");
  const [fServices, setFServices] = useState<string[]>([]);

  const load = useCallback(() => {
    packagesApi.ofClient(businessId, clientId).then((r) => setList(r.packages)).catch(() => {});
    packagesApi.types(businessId).then((r) => setTypes(r.packageTypes)).catch(() => {});
  }, [businessId, clientId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (canManage) scheduling.services(businessId).then((r) => setServices(r.services)).catch(() => {});
  }, [businessId, canManage]);

  function startFix(pk: ClientPackage) {
    setMessage(null);
    setRefunding(null);
    setAdding(false);
    setFixing(pk.id);
    setFName(pk.name);
    setFLeft(String(pk.sessionsLeft));
    setFValue((pk.valueLeftCents / 100).toFixed(2));
    setFServices(pk.serviceIds);
  }

  async function saveFix(e: FormEvent, pk: ClientPackage) {
    e.preventDefault();
    setMessage(null);
    const sessions = Number(fLeft);
    const cents = pk.source === "sale" ? pk.valueLeftCents : parseDollars(fValue);
    if (!fName.trim() || !fLeft || !Number.isInteger(sessions) || sessions < 1 || cents === null) {
      return setMessage({ kind: "error", text: "Enter the package name, at least 1 session left, and what the sessions are worth. To close a package, use Refund unused." });
    }
    try {
      await api(`/api/businesses/${businessId}/client-packages/${pk.id}`, { method: "PUT", body: { name: fName, sessionsLeft: sessions, valueLeftCents: cents, serviceIds: fServices } });
      setMessage({ kind: "success", text: `${fName} corrected: ${sessions} ${sessions === 1 ? "session" : "sessions"} left, ${formatCents(cents)} prepaid.` });
      setFixing(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function addExisting(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const cents = parseDollars(value);
    const sessions = Number(left);
    if (!name.trim() || !Number.isInteger(sessions) || sessions < 1 || cents === null) return setMessage({ kind: "error", text: "Enter the package name, sessions left and what they are worth." });
    try {
      await api(`/api/businesses/${businessId}/clients/${clientId}/packages`, { body: { name, sessionsLeft: sessions, valueLeftCents: cents, ...(typeId ? { packageTypeId: typeId } : {}) } });
      setMessage({ kind: "success", text: `${name} added with ${sessions} sessions left.` });
      setAdding(false);
      setName("");
      setLeft("");
      setValue("");
      setTypeId("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  async function refund(e: FormEvent, pk: ClientPackage) {
    e.preventDefault();
    const cents = parseDollars(refundText);
    if (cents === null) return setMessage({ kind: "error", text: "Enter the amount to refund." });
    try {
      await api(`/api/businesses/${businessId}/client-packages/${pk.id}/refund`, { body: { method: refundMethod, amountCents: cents } });
      setMessage({ kind: "success", text: `${formatCents(cents)} refunded. ${pk.name} is closed.` });
      setRefunding(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not refund." });
    }
  }

  const open = list.filter((p) => !p.closed);
  if (!on && !list.length) return null;
  return (
    <section className="card stack" aria-labelledby="pk-title">
      <h2 id="pk-title">Packages</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {open.length === 0 ? (
        <p className="muted">No packages with sessions left.</p>
      ) : (
        <ul className="visit-list">
          {open.map((pk) => (
            <li key={pk.id} className="stack">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  <strong>{pk.name}</strong>: {pk.sessionsLeft} of {pk.sessionsTotal} sessions left · {formatCents(pk.valueLeftCents)} prepaid
                </span>
                <span className="row">
                  {canManage && fixing !== pk.id && (
                    <button className="btn btn-secondary" onClick={() => startFix(pk)}>
                      Correct<span className="visually-hidden"> {pk.name}</span>
                    </button>
                  )}
                  {canSell && refunding !== pk.id && (
                    <button className="btn btn-secondary" onClick={() => { setFixing(null); setRefunding(pk.id); setRefundText((pk.valueLeftCents / 100).toFixed(2)); }}>
                      Refund unused<span className="visually-hidden"> sessions of {pk.name}</span>
                    </button>
                  )}
                </span>
              </div>
              {pk.corrections.length > 0 && (
                <ul className="hint" aria-label={`Corrections to ${pk.name}`}>
                  {pk.corrections.map((c, i) => (
                    <li key={i}>
                      Corrected {shortDate(c.date)}: {c.sessionsBefore} → {c.sessionsAfter} sessions left
                      {c.valueBefore !== c.valueAfter && `, ${formatCents(c.valueBefore)} → ${formatCents(c.valueAfter)}`}
                    </li>
                  ))}
                </ul>
              )}
              {fixing === pk.id && (
                <form className="stack" onSubmit={(e) => saveFix(e, pk)} noValidate aria-label={`Correct ${pk.name}`}>
                  <p className="hint">
                    {pk.sessionsTotal - pk.sessionsLeft} {pk.sessionsTotal - pk.sessionsLeft === 1 ? "session was" : "sessions were"} already used; those stay as they are. The change is recorded.
                  </p>
                  <Field label="Package name" value={fName} onChange={(e) => setFName(e.target.value)} autoFocus />
                  <Field label="Sessions left" inputMode="numeric" value={fLeft} onChange={(e) => setFLeft(e.target.value.replace(/\D/g, ""))} />
                  {pk.source === "sale" ? (
                    <p className="hint">
                      Prepaid value: {formatCents(pk.valueLeftCents)}. It stays what the client paid; to give money back, use Refund unused.
                    </p>
                  ) : (
                    <Field label="What the sessions left are worth, in dollars" hint="The prepaid balance you owe the client for this package." inputMode="decimal" value={fValue} onChange={(e) => setFValue(e.target.value)} />
                  )}
                  {services.length > 0 && (
                    <fieldset>
                      <legend className="legend">Can be used for (leave all unticked for any service)</legend>
                      <div className="area-grid">
                        {services.map((svc) => (
                          <label key={svc.id} className="choice compact">
                            <input type="checkbox" checked={fServices.includes(svc.id)} onChange={(e) => setFServices(e.target.checked ? [...fServices, svc.id] : fServices.filter((x) => x !== svc.id))} />
                            <span>{svc.name}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  <div className="row">
                    <button className="btn" type="submit">
                      Save correction
                    </button>
                    <button className="btn btn-secondary" type="button" onClick={() => setFixing(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {refunding === pk.id && (
                <form className="stack" onSubmit={(e) => refund(e, pk)} noValidate>
                  <fieldset>
                    <legend className="legend">Refund how?</legend>
                    <div className="method-grid">
                      {MONEY_METHODS.map((m) => (
                        <label key={m} className="choice compact">
                          <input type="radio" name={`refund-${pk.id}`} checked={refundMethod === m} onChange={() => setRefundMethod(m)} />
                          <span>{PAYMENT_METHOD_LABELS[m]}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <Field label="Amount to refund in dollars" hint={`Up to ${formatCents(pk.valueLeftCents)}. Anything not refunded counts as earned. The package is then closed.`} inputMode="decimal" value={refundText} onChange={(e) => setRefundText(e.target.value)} />
                  <div className="row">
                    <button className="btn" type="submit">
                      Refund and close
                    </button>
                    <button className="btn btn-secondary" type="button" onClick={() => setRefunding(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && !adding && (
        <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setAdding(true)}>
          Add a package bought before No SAS Business
        </button>
      )}
      {adding && (
        <form className="stack" onSubmit={addExisting} noValidate>
          {types.length > 0 && (
            <div className="field">
              <label htmlFor="ex-type">Which package</label>
              <select
                id="ex-type"
                value={typeId}
                onChange={(e) => {
                  setTypeId(e.target.value);
                  const t = types.find((x) => x.id === e.target.value);
                  if (t) {
                    setName(t.name);
                    if (left) setValue(((Math.floor(t.priceCents / t.sessions) * Number(left)) / 100).toFixed(2));
                  }
                }}
              >
                <option value="">Other</option>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <Field label="Package name" value={name} onChange={(e) => setName(e.target.value)} />
          <Field
            label="Sessions left"
            inputMode="numeric"
            value={left}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "");
              setLeft(v);
              const t = types.find((x) => x.id === typeId);
              if (t && v) setValue(((Math.floor(t.priceCents / t.sessions) * Number(v)) / 100).toFixed(2));
            }}
          />
          <Field label="What those sessions are worth, in dollars" hint="Usually sessions left × what the client paid per session. This is the prepaid balance you owe them." inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          <div className="row">
            <button className="btn" type="submit">
              Add package
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
