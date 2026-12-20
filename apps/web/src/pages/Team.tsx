import { TextArea } from "../components/TextArea";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { SPECIALTIES, formatCents, getSpecialty, planPrice } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { dayIn, shortDate } from "../lib/dates";
import { ROLE_LABELS, ROLE_SHORT, joinLink, team, type TeamInvite, type TeamMember, type TeamRole } from "../lib/team";

type Pick = { kind: "specialty"; id: string } | { kind: "bookkeeper" } | { kind: "front_desk" } | { kind: "tester" };

const specialtyTitle = (id: string | null) => getSpecialty(id)?.title ?? "";

/** The team: add a chiropractor, trainer, stylist (or anyone) in one click, and manage who is on it. */
export function Team() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ members: TeamMember[]; invites: TeamInvite[] } | null>(null);
  const [confirmUnfinished, setConfirmUnfinished] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("staff");
  const [link, setLink] = useState<{ url: string; who: string } | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState<{ userId: string; role: TeamRole; specialty: string | null } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const formTitle = useRef<HTMLHeadingElement>(null);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId) return;
    team
      .list(businessId)
      .then(setData)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the team." }));
  }, [businessId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("members:manage")) return <Alert kind="info">Only the owner and admins can manage the team.</Alert>;

  function choose(p: Pick) {
    setPick(p);
    setRole(p.kind === "bookkeeper" ? "bookkeeper" : p.kind === "front_desk" ? "front_desk" : p.kind === "tester" ? "owner" : "staff");
    setLink(null);
    setMessage(null);
    setTimeout(() => formTitle.current?.focus(), 0);
  }

  const practiceBusiness = business.plan?.status === "practice";
  const pickTitle = pick ? (pick.kind === "bookkeeper" ? "Bookkeeper or accountant" : pick.kind === "front_desk" ? "Front desk person" : pick.kind === "tester" ? "Tester" : specialtyTitle(pick.id)) : "";

  async function invite(e: FormEvent, sendEmail: boolean) {
    e.preventDefault();
    if (!pick) return;
    setMessage(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setMessage({ kind: "error", text: "Enter their email address." });
    setBusy(true);
    try {
      const r = await team.invite(business!.id, {
        name: name.trim(),
        email: email.trim(),
        role,
        specialty: pick.kind === "specialty" ? pick.id : null,
        ...(sendEmail ? { emailTo: { base: window.location.origin } } : {}),
      });
      const who = name.trim() || email.trim();
      setLink({ url: joinLink(r.token), who });
      const services = r.servicesAdded ? ` ${r.servicesAdded} ${pickTitle.toLowerCase()} services were added: set their prices in Services.` : "";
      setMessage({ kind: "success", text: `${sendEmail ? (r.emailed ? `Invitation emailed to ${email.trim()}.` : "The email could not be sent; copy the link below instead.") : `Invitation ready for ${who}.`}${services}` });
      setName("");
      setEmail("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The invitation was not created." });
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setMessage({ kind: "success", text: "Link copied." });
    } catch {
      setMessage({ kind: "success", text: "Select the link and copy it." });
    }
  }

  async function saveChange(m: TeamMember) {
    if (!changing) return;
    try {
      const r = await team.update(business!.id, m.userId, { role: changing.role, specialty: changing.role === "bookkeeper" || changing.role === "accountant" || changing.role === "front_desk" ? null : changing.specialty });
      setMessage({ kind: "success", text: `Saved for ${m.name}.${r.servicesAdded ? ` ${r.servicesAdded} services were added: set their prices in Services.` : ""}` });
      setChanging(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function remove(m: TeamMember) {
    try {
      await team.remove(business!.id, m.userId);
      setMessage({ kind: "success", text: `${m.name} is no longer on the team.` });
      setConfirmRemove(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove." });
      setConfirmRemove(null);
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="Add a chiropractor, physical therapist, trainer, stylist or anyone else in one click. Each person gets their own schedule and sign-in.">Team</PageTitle>
      <Alert kind="info">
        Each person sees only their own clients, you included. Other people's appointments show as Busy. A client's information is shared only with the
        client's OK: on their consent form, or recorded by their provider on the client page.
      </Alert>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      <section className="stack" aria-labelledby="add-title">
        <h2 id="add-title">Add someone</h2>
        <ul className="specialty-grid" aria-label="What do they do?">
          {practiceBusiness && (
            <li>
              <button className="specialty-card" aria-pressed={pick?.kind === "tester"} onClick={() => choose({ kind: "tester" })}>
                <span aria-hidden="true" className="specialty-icon">
                  🧪
                </span>
                <span>Tester (owner: everything)</span>
              </button>
            </li>
          )}
          {SPECIALTIES.map((s) => (
            <li key={s.id}>
              <button className="specialty-card" aria-pressed={pick?.kind === "specialty" && pick.id === s.id} onClick={() => choose({ kind: "specialty", id: s.id })}>
                <span aria-hidden="true" className="specialty-icon">
                  {s.icon}
                </span>
                <span>{s.title}</span>
              </button>
            </li>
          ))}
          <li>
            <button className="specialty-card" aria-pressed={pick?.kind === "front_desk"} onClick={() => choose({ kind: "front_desk" })}>
              <span aria-hidden="true" className="specialty-icon">
                🛎️
              </span>
              <span>Front desk / scheduler</span>
            </button>
          </li>
          <li>
            <button className="specialty-card" aria-pressed={pick?.kind === "bookkeeper"} onClick={() => choose({ kind: "bookkeeper" })}>
              <span aria-hidden="true" className="specialty-icon">
                🧮
              </span>
              <span>Bookkeeper or accountant</span>
            </button>
          </li>
        </ul>

        {pick && (
          <form className="card stack" onSubmit={(e) => invite(e, false)} noValidate aria-labelledby="invite-title">
            <h3 id="invite-title" ref={formTitle} tabIndex={-1}>
              Invite a {pickTitle.toLowerCase()}
            </h3>
            {pick.kind === "specialty" && (getSpecialty(pick.id)?.services.length ?? 0) > 0 && (
              <p className="hint" style={{ margin: 0 }}>
                Adds the usual {getSpecialty(pick.id)!.field.toLowerCase()} services ({getSpecialty(pick.id)!.services.map((s) => s.name.toLowerCase()).join(", ")}) if you do not have them yet. You set the prices.
              </p>
            )}
            {pick.kind === "tester" && (
              <p className="hint" style={{ margin: 0 }}>
                They become an owner of this practice business: accounting, payroll, settings and the team, and they can reset it to fresh fake data. They never see
                your own business.
              </p>
            )}
            {pick.kind === "front_desk" && (
              <p className="hint" style={{ margin: 0 }}>
                They book, send reminders and forms, and check out for every provider. They see client names and contact details only after signing the
                confidentiality agreement, and never notes, form answers or health details.
              </p>
            )}
            <Field label="Their name (optional)" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            <Field label="Their email" type="email" hint="They sign in with this email." value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
            {pick.kind === "bookkeeper" && (
              <div className="field">
                <label htmlFor="invite-role">What they can do in No SAS Business</label>
                <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as TeamRole)}>
                  {(["bookkeeper", "accountant"] as const).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {pick.kind === "specialty" && (
              <div className="field">
                <label htmlFor="invite-role">What they can do in No SAS Business</label>
                <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as TeamRole)}>
                  {(["staff", "manager", "admin"] as const).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {data && business?.plan && business.plan.status !== "comped" && !practiceBusiness && (() => {
              // Accountants join free (owner, 2026-12-20); everyone else counts, those already invited too.
              const counted = (r: TeamRole) => r !== "accountant";
              const invitedCounted = data.invites.filter((i) => counted(i.role)).length;
              const now = data.members.filter((m) => counted(m.role)).length + invitedCounted;
              const free = pick.kind === "bookkeeper" && role === "accountant";
              const before = planPrice(now, 1);
              const after = planPrice(now + 1, 1);
              const who = `${now} ${now === 1 ? "person" : "people"}${invitedCounted ? ", counting those already invited" : ""}`;
              const toTeam = before.plan === "solo" && after.plan === "team" ? " (from Solo to Team)" : "";
              return (
                <p className="hint" style={{ margin: 0 }}>
                  {free
                    ? "Accountants join free: your No SAS Business plan price stays the same."
                    : after.totalCents === before.totalCents
                      ? `When they join, your No SAS Business plan price stays the same (you have ${who}).`
                      : `When they join, your No SAS Business plan goes up ${formatCents(after.totalCents - before.totalCents)} a month${toTeam} (you have ${who}).`}
                </p>
              );
            })()}
            <div className="row">
              <button className="btn" type="submit" disabled={busy}>
                Get an invitation link
              </button>
              {!practiceBusiness && (
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={(e) => invite(e as unknown as FormEvent, true)}>
                  Email the invitation
                </button>
              )}
            </div>
            {link && (
              <div className="stack">
                <label htmlFor="join-link" style={{ overflowWrap: "anywhere" }}>Link for {link.who} (works for 14 days, only for their email)</label>
                <input id="join-link" readOnly value={link.url} onFocus={(e) => e.target.select()} />
                <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={copy}>
                  Copy link
                </button>
              </div>
            )}
          </form>
        )}
      </section>

      {data && data.invites.length > 0 && (
        <section className="stack" aria-labelledby="invites-title">
          <h2 id="invites-title">Waiting to join</h2>
          <ul className="visit-list">
            {data.invites.map((i) => {
              const who = i.name || i.email;
              return (
                <li key={i.id} className="card stack">
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{who}</strong>
                      <br />
                      <span className="hint">
                        {i.specialty ? specialtyTitle(i.specialty) : ROLE_SHORT[i.role]} · {i.email} · until {shortDate(dayIn(i.expiresAt, business?.timezone))}
                      </span>
                    </span>
                    <button
                      className="btn btn-secondary"
                      onClick={async () => {
                        await team.cancelInvite(business.id, i.id).catch(() => {});
                        setMessage({ kind: "success", text: `Invitation for ${who} cancelled.` });
                        load();
                      }}
                    >
                      Cancel invitation<span className="visually-hidden"> for {who}</span>
                    </button>
                  </div>
                  {i.signUpStartedAt && (
                    <div className="stack">
                      <p style={{ margin: 0 }}>
                        They started making an account on {shortDate(dayIn(i.signUpStartedAt, business?.timezone))} but didn't finish joining. If they're stuck, remove the unfinished sign-up and they
                        can start again from the same invitation link.
                      </p>
                      {confirmUnfinished === i.id ? (
                        <div className="row" role="group" aria-label={`Remove ${who}'s unfinished sign-up?`}>
                          <button
                            className="btn btn-danger"
                            onClick={async () => {
                              try {
                                await team.removeUnfinished(business.id, i.id);
                                setMessage({ kind: "success", text: `${who}'s unfinished sign-up was removed. They can start again from the invitation link.` });
                              } catch (err) {
                                setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove it." });
                              }
                              setConfirmUnfinished(null);
                              load();
                            }}
                          >
                            Yes, remove it
                          </button>
                          <button className="btn btn-secondary" onClick={() => setConfirmUnfinished(null)}>
                            Keep it
                          </button>
                        </div>
                      ) : (
                        <button className="btn btn-secondary" onClick={() => setConfirmUnfinished(i.id)}>
                          Remove unfinished sign-up<span className="visually-hidden"> for {who}</span>
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="stack" aria-labelledby="members-title">
        <h2 id="members-title">On your team{data ? ` (${data.members.length})` : ""}</h2>
        {!data && <p role="status">Loading…</p>}
        {data && (
          <ul className="visit-list">
            {data.members.map((m) => (
              <li key={m.userId} className="card stack" style={{ gap: "0.5rem" }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span>
                    <strong>
                      {m.name}
                      {m.isYou && " (you)"}
                    </strong>
                    <br />
                    <span className="hint">
                      {[m.specialty ? specialtyTitle(m.specialty) : null, ROLE_SHORT[m.role], m.email].filter(Boolean).join(" · ")}
                      {m.role === "front_desk" && (m.agreementSignedAt ? ` · Agreement signed ${shortDate(dayIn(m.agreementSignedAt, business?.timezone))}` : " · Agreement not signed yet")}
                    </span>
                  </span>
                  <span className="row">
                    <button
                      className="btn btn-secondary"
                      aria-expanded={changing?.userId === m.userId}
                      onClick={() => setChanging(changing?.userId === m.userId ? null : { userId: m.userId, role: m.role, specialty: m.specialty })}
                    >
                      Change<span className="visually-hidden"> {m.name}</span>
                    </button>
                    {m.role !== "owner" && !m.isYou && (
                      <button className="btn btn-secondary" aria-expanded={confirmRemove === m.userId} onClick={() => setConfirmRemove(confirmRemove === m.userId ? null : m.userId)}>
                        Remove<span className="visually-hidden"> {m.name}</span>
                      </button>
                    )}
                  </span>
                </div>
                {changing?.userId === m.userId && (
                  <div className="stack">
                    {m.role !== "owner" && (
                      <div className="field">
                        <label htmlFor={`role-${m.userId}`}>What they can do</label>
                        <select id={`role-${m.userId}`} value={changing.role} onChange={(e) => setChanging({ ...changing, role: e.target.value as TeamRole })}>
                          {(["admin", "manager", "staff", "front_desk", "bookkeeper", "accountant"] as const).map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {changing.role !== "bookkeeper" && changing.role !== "accountant" && changing.role !== "front_desk" && (
                      <div className="field">
                        <label htmlFor={`spec-${m.userId}`}>What they do</label>
                        <select id={`spec-${m.userId}`} value={changing.specialty ?? ""} onChange={(e) => setChanging({ ...changing, specialty: e.target.value || null })}>
                          <option value="">Not set</option>
                          {SPECIALTIES.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <button className="btn" style={{ justifySelf: "start" }} onClick={() => saveChange(m)}>
                      Save<span className="visually-hidden"> {m.name}</span>
                    </button>
                  </div>
                )}
                {confirmRemove === m.userId && (
                  <div className="row">
                    <span>Remove {m.name} from the team? Their account stays; their past visits and notes stay.</span>
                    <button className="btn btn-danger" onClick={() => remove(m)}>
                      Yes, remove
                    </button>
                    <button className="btn btn-secondary" onClick={() => setConfirmRemove(null)}>
                      Keep
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <AgreementWording businessId={business.id} />
        <p className="hint">
          New people need <Link to="/availability">working hours</Link> before clients can book them online, and their services need prices in <Link to="/services">Services</Link>.
        </p>
      </section>
    </div>
  );
}

/** The owner's wording for the front desk's confidentiality agreement. */
function AgreementWording({ businessId }: { businessId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  async function start() {
    const r = await api<{ text: string }>(`/api/businesses/${businessId}/agreement`);
    setText(r.text);
    setOpen(true);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/businesses/${businessId}/agreement/text`, { method: "PUT", body: { text } });
      setNote({ kind: "success", text: "Saved. New signatures use this wording; people who already signed keep the wording they signed." });
      setOpen(false);
    } catch (err) {
      setNote({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  return (
    <div className="stack">
      {note && <Alert kind={note.kind}>{note.text}</Alert>}
      {!open ? (
        <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => void start()}>
          Front desk confidentiality agreement wording
        </button>
      ) : (
        <form className="card stack" onSubmit={save}>
          <TextArea label="Confidentiality agreement" hint="Front desk people read and sign this before seeing client details. Leave a blank line between paragraphs. Have it checked for your practice." rows={12} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row">
            <button className="btn" type="submit">
              Save wording
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
