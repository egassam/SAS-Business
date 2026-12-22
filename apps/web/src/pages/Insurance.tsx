import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { CLAIM_LATE_DAYS, CLAIM_STATUS_LABELS, PAYER_KINDS, formatCents, parseDollars, type PayerKind } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { Place, Select } from "../components/InsuranceFields";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { dollars, errText, insurance, useLoad, type ClaimItem, type Code, type InsuranceHome, type Payer } from "../lib/insurance";

const late = (c: ClaimItem) => c.waitingDays !== null && c.waitingDays >= CLAIM_LATE_DAYS;

/** Insurance billing: claims to follow up first, then the insurance companies, the practice's codes and printing. */
export function Insurance() {
  const { business } = useCurrentBusiness();
  const { data, error, reload } = useLoad(business ? () => insurance.home(business.id) : null, business?.id ?? "");
  const [show, setShow] = useState("open");
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !data) return <p role="status">Loading…</p>;
  const follow = data.claims.filter((c) => c.status === "denied" || late(c));
  const list = data.claims.filter((c) => show === "all" || (show === "draft" ? c.status === "draft" : show === "open" ? ["draft", "sent", "partly_paid", "denied"].includes(c.status) : c.status === "paid" || c.status === "closed"));
  const saved = (text: string) => {
    setMsg(text);
    reload();
  };
  return (
    <div className="stack">
      <PageTitle sub="Paper CMS-1500 claims for health, auto and workers' comp insurance.">Insurance billing</PageTitle>
      {msg && <Alert kind="success">{msg}</Alert>}
      {follow.length > 0 && (
        <section className="card stack" aria-labelledby="ins-follow">
          <h2 id="ins-follow" style={{ margin: 0 }}>To follow up</h2>
          <p className="hint" style={{ margin: 0 }}>Denied, or no answer in {CLAIM_LATE_DAYS} days or more.</p>
          <ClaimList claims={follow} label="Claims to follow up" />
        </section>
      )}
      <section className="stack" aria-labelledby="ins-claims">
        <h2 id="ins-claims" style={{ margin: 0 }}>Claims</h2>
        <p className="hint" style={{ margin: 0 }}>To start one, open the client, then Insurance.</p>
        <Link className="btn btn-secondary" to="/clients" style={{ justifySelf: "start" }}>Clients</Link>
        <Select label="Show" value={show} onChange={setShow}>
          <option value="open">Open</option>
          <option value="draft">Not sent yet</option>
          <option value="done">Finished and closed</option>
          <option value="all">All</option>
        </Select>
        {list.length ? <ClaimList claims={list} label="Claims" /> : <p className="muted">No claims here.</p>}
      </section>
      <Payers businessId={business.id} payers={data.payers} onSaved={saved} />
      <Codes businessId={business.id} data={data} onSaved={saved} />
      <Printing businessId={business.id} print={data.print} onSaved={saved} />
      <p>
        <Link to="/statement-settings">Your tax ID, address and NPI numbers</Link> go on every claim.
      </p>
    </div>
  );
}

function ClaimList({ claims, label }: { claims: ClaimItem[]; label: string }) {
  return (
    <ul className="visit-list" aria-label={label}>
      {claims.map((c) => (
        <li key={c.id}>
          <Link className="card more-link" to={`/insurance/claims/${c.id}`}>
            <strong>
              {c.clientName}, claim {c.number}
            </strong>
            <span>
              {c.payer} · {formatCents(c.totalCents)}
              {c.paidCents ? ` · ${formatCents(c.paidCents)} paid` : ""}
            </span>
            <span className="hint">
              {CLAIM_STATUS_LABELS[c.status]}
              {c.sentOn && `, sent ${shortDate(c.sentOn)}`}
              {late(c) && ` (${c.waitingDays} days ago)`}
              {c.second && " · Second insurance"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const EMPTY_PAYER: Omit<Payer, "id"> = { name: "", kind: "group", address: "", city: "", state: "", zip: "", phone: "" };

function Payers({ businessId, payers, onSaved }: { businessId: string; payers: Payer[]; onSaved: (t: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function remove(p: Payer) {
    try {
      await insurance.removePayer(businessId, p.id);
      setError(null);
      onSaved(`${p.name} removed.`);
    } catch (e) {
      setError(errText(e, "Could not remove it."));
    }
  }
  const done = (t: string) => {
    setEditing(null);
    setError(null);
    onSaved(t);
  };
  return (
    <section className="card stack" aria-labelledby="ins-payers">
      <h2 id="ins-payers" style={{ margin: 0 }}>Insurance companies</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {payers.length > 0 && (
        <ul className="setup-list">
          {payers.map((p) => (
            <li key={p.id} className="stack" style={{ gap: "0.25rem" }}>
              <strong>{p.name}</strong>
              <span className="hint">{[p.address, p.city, p.state, p.zip].filter(Boolean).join(", ") || "No claims address yet"}{p.phone && ` · ${p.phone}`}</span>
              {editing === p.id ? (
                <PayerForm businessId={businessId} payer={p} onDone={done} onCancel={() => setEditing(null)} />
              ) : (
                <div className="row">
                  <button className="btn btn-secondary" type="button" onClick={() => setEditing(p.id)}>Change<span className="visually-hidden"> {p.name}</span></button>
                  <button className="btn btn-secondary" type="button" onClick={() => remove(p)}>Remove<span className="visually-hidden"> {p.name}</span></button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing === "new" ? (
        <PayerForm businessId={businessId} onDone={done} onCancel={() => setEditing(null)} />
      ) : (
        <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setEditing("new")}>Add an insurance company</button>
      )}
    </section>
  );
}

function PayerForm({ businessId, payer, onDone, onCancel }: { businessId: string; payer?: Payer; onDone: (t: string) => void; onCancel: () => void }) {
  const [v, setV] = useState<Omit<Payer, "id">>(payer ?? EMPTY_PAYER);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<Omit<Payer, "id">>) => setV({ ...v, ...p });
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await insurance.savePayer(businessId, payer?.id ?? null, { name: v.name, kind: v.kind, address: v.address, city: v.city, state: v.state, zip: v.zip, phone: v.phone });
      onDone(`${v.name.trim()} saved.`);
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={payer ? `Change ${payer.name}` : "Add an insurance company"}>
      {error && <Alert kind="error">{error}</Alert>}
      <Field label="Name" autoFocus autoComplete="off" maxLength={80} value={v.name} onChange={(e) => set({ name: e.target.value })} />
      <Select label="Type (box 1 on the form)" value={v.kind} onChange={(k) => set({ kind: k as PayerKind })}>
        {PAYER_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
      </Select>
      <Field label="Claims address" hint="On the back of the insurance card, or from the adjuster." autoComplete="off" maxLength={80} value={v.address} onChange={(e) => set({ address: e.target.value })} />
      <Place v={v} set={set} />
      <Field label="Phone (optional)" type="tel" autoComplete="off" maxLength={30} value={v.phone} onChange={(e) => set({ phone: e.target.value })} />
      <div className="row">
        <button className="btn" type="submit">Save company</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function Codes({ businessId, data, onSaved }: { businessId: string; data: InsuranceHome; onSaved: (t: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = (t: string) => {
    setEditing(null);
    setError(null);
    onSaved(t);
  };
  async function remove(c: Code) {
    try {
      await insurance.removeCode(businessId, c.id);
      done(`${c.code} removed.`);
    } catch (e) {
      setError(errText(e, "Could not remove it."));
    }
  }
  return (
    <section className="card stack" aria-labelledby="ins-codes">
      <h2 id="ins-codes" style={{ margin: 0 }}>Your procedure codes</h2>
      <p className="hint" style={{ margin: 0 }}>The codes you bill, with your usual charge. Type them from your own code book or the insurer: the CPT list belongs to the American Medical Association, so it isn't included here.</p>
      {error && <Alert kind="error">{error}</Alert>}
      {data.codes.length > 0 && (
        <ul className="setup-list">
          {data.codes.map((c) => (
            <li key={c.id} className="stack" style={{ gap: "0.25rem" }}>
              <strong>{[c.code, ...c.modifiers].join(" ")}{c.label && `, ${c.label}`}</strong>
              <span className="hint">{formatCents(c.chargeCents)} for {c.units} unit{c.units === 1 ? "" : "s"}{c.serviceId && ` · ${data.services.find((s) => s.id === c.serviceId)?.name ?? ""}`}</span>
              {editing === c.id ? (
                <CodeForm businessId={businessId} code={c} services={data.services} onDone={done} onCancel={() => setEditing(null)} />
              ) : (
                <div className="row">
                  <button className="btn btn-secondary" type="button" onClick={() => setEditing(c.id)}>Change<span className="visually-hidden"> {c.code}</span></button>
                  <button className="btn btn-secondary" type="button" onClick={() => remove(c)}>Remove<span className="visually-hidden"> {c.code}</span></button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing === "new" ? (
        <CodeForm businessId={businessId} services={data.services} onDone={done} onCancel={() => setEditing(null)} />
      ) : (
        <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setEditing("new")}>Add a code</button>
      )}
    </section>
  );
}

function CodeForm({ businessId, code, services, onDone, onCancel }: { businessId: string; code?: Code; services: InsuranceHome["services"]; onDone: (t: string) => void; onCancel: () => void }) {
  const [v, setV] = useState({ code: code?.code ?? "", modifiers: code?.modifiers.join(" ") ?? "", label: code?.label ?? "", charge: dollars(code?.chargeCents ?? 0), units: String(code?.units ?? 1), serviceId: code?.serviceId ?? "" });
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  async function save(e: FormEvent) {
    e.preventDefault();
    const chargeCents = parseDollars(v.charge);
    if (chargeCents === null) return setError("Enter the charge, like 45.00.");
    if (!/^[1-9]\d?$/.test(v.units.trim())) return setError("Units are a whole number, 1 to 99.");
    try {
      await insurance.saveCode(businessId, code?.id ?? null, { code: v.code, modifiers: v.modifiers.split(/[\s,]+/).filter(Boolean), label: v.label, chargeCents, units: Number(v.units), serviceId: v.serviceId || null });
      onDone(`${v.code.toUpperCase().trim()} saved.`);
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={code ? `Change ${code.code}` : "Add a code"}>
      {error && <Alert kind="error">{error}</Alert>}
      <Field label="Code" autoFocus autoComplete="off" maxLength={5} value={v.code} onChange={(e) => set({ code: e.target.value })} />
      <Field label="Modifiers (optional)" hint="2 letters or digits each, with a space between." autoComplete="off" maxLength={11} value={v.modifiers} onChange={(e) => set({ modifiers: e.target.value })} />
      <Field label="Your own name for it (optional)" autoComplete="off" maxLength={120} value={v.label} onChange={(e) => set({ label: e.target.value })} />
      <Field label="Charge for all the units ($)" inputMode="decimal" autoComplete="off" value={v.charge} onChange={(e) => set({ charge: e.target.value })} />
      <Field label="Units" hint="For timed codes, how many the visit usually has." inputMode="numeric" autoComplete="off" value={v.units} onChange={(e) => set({ units: e.target.value })} />
      {services.length > 0 && (
        <Select label="Service it goes with (optional)" hint="A claim made from a visit for this service starts with this code." value={v.serviceId} onChange={(serviceId) => set({ serviceId })}>
          <option value="">None</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      )}
      <div className="row">
        <button className="btn" type="submit">Save code</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function Printing({ businessId, print, onSaved }: { businessId: string; print: { x: number; y: number }; onSaved: (t: string) => void }) {
  const [x, setX] = useState((print.x / 100).toFixed(2));
  const [y, setY] = useState((print.y / 100).toFixed(2));
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const n = [x, y].map((v) => Math.round(Number(v.trim() || 0) * 100));
    if (n.some((v) => !Number.isFinite(v) || Math.abs(v) > 100)) return setError("Use inches from -1 to 1, like 0.05 or -0.10.");
    try {
      await insurance.savePrint(businessId, { x: n[0]!, y: n[1]! });
      setError(null);
      onSaved("Printing position saved.");
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <section className="card stack" aria-labelledby="ins-print">
      <h2 id="ins-print" style={{ margin: 0 }}>Printing on the form</h2>
      <p style={{ margin: 0 }}>Claims print onto the red CMS-1500 (02/12) form, which you buy from an office supply store: insurers don't take copies of it. Only the typing is printed.</p>
      <p style={{ margin: 0 }}>Print a claim on plain paper first, at 100% size (not Fit to page), and hold it against the form up to a light. If the typing is off, move it here.</p>
      <form className="stack" onSubmit={save} noValidate aria-label="Printing position">
        {error && <Alert kind="error">{error}</Alert>}
        <Field label="Move right, in inches" hint="Minus moves it left." autoComplete="off" value={x} onChange={(e) => setX(e.target.value)} />
        <Field label="Move down, in inches" hint="Minus moves it up." autoComplete="off" value={y} onChange={(e) => setY(e.target.value)} />
        <button className="btn btn-secondary" type="submit" style={{ justifySelf: "start" }}>Save position</button>
      </form>
    </section>
  );
}
