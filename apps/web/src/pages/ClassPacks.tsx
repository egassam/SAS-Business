import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatCents, parseDollars } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { DESK_METHODS, classPacks, type ClassPack, type DeskMethod, type PackType, type PackTypeBody } from "../lib/classes";
import { shortDate } from "../lib/dates";
import { scheduling, type Client } from "../lib/scheduling";

type Message = { kind: "success" | "error"; text: string } | null;

const classesWord = (n: number) => `${n} class${n === 1 ? "" : "es"}`;
export const describePackType = (t: Pick<PackType, "classes" | "priceCents" | "validDays">) =>
  `${classesWord(t.classes)} for ${t.priceCents ? formatCents(t.priceCents) : "free"} · ${t.validDays ? `use within ${t.validDays} day${t.validDays === 1 ? "" : "s"}` : "never expires"}`;

interface TypeForm {
  name: string;
  classes: string;
  price: string;
  expires: boolean;
  days: string;
  online: boolean;
  active: boolean;
}

/**
 * Class packs the owner sells (owner, 2026-12-17): number of classes, price and an optional expiry. Shown on the
 * Classes and rules page. Packs already bought keep what they were bought with.
 */
export function ClassPackTypes({ businessId, cardPayments }: { businessId: string; cardPayments: boolean }) {
  const [types, setTypes] = useState<PackType[] | null>(null);
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [form, setForm] = useState<TypeForm | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);

  const load = () => {
    classPacks
      .types(businessId)
      .then((r) => setTypes(r.types))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load class packs." }));
  };
  useEffect(load, [businessId]);
  useEffect(() => {
    if (editing) heading.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (message) messageRef.current?.focus();
  }, [message]);

  const set = (p: Partial<TypeForm>) => setForm((f) => (f ? { ...f, ...p } : f));
  const start = (t: PackType | null) => {
    setMessage(null);
    setEditing(t ? t.id : "new");
    setForm(
      t
        ? { name: t.name, classes: String(t.classes), price: (t.priceCents / 100).toFixed(2), expires: t.validDays !== null, days: String(t.validDays ?? 90), online: t.online, active: t.active }
        : { name: "", classes: "10", price: "", expires: true, days: "90", online: true, active: true },
    );
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !editing) return;
    const price = parseDollars(form.price || "0");
    const classes = Number(form.classes);
    const days = Number(form.days);
    if (!form.name.trim()) return setMessage({ kind: "error", text: "Name the pack." });
    if (!Number.isInteger(classes) || classes < 1 || classes > 200) return setMessage({ kind: "error", text: "Enter the number of classes, from 1 to 200." });
    if (price === null) return setMessage({ kind: "error", text: "Enter the price in dollars, like 120.00." });
    if (form.expires && (!Number.isInteger(days) || days < 1 || days > 3650)) return setMessage({ kind: "error", text: "Enter how many days the pack lasts, from 1 to 3650." });
    const body: PackTypeBody = { name: form.name.trim(), classes, priceCents: price, validDays: form.expires ? days : null, online: form.online, active: form.active };
    setBusy(true);
    setMessage(null);
    try {
      if (editing === "new") await classPacks.addType(businessId, body);
      else await classPacks.saveType(businessId, editing, body);
      setMessage({ kind: "success", text: `${body.name} saved.` });
      setEditing(null);
      setForm(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the pack." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack" aria-labelledby="cp-types">
      <h2 id="cp-types">Class packs</h2>
      <p className="hint">
        A set number of classes for one person, bought at the desk{cardPayments ? " or online on the class page" : ""}. They get a private link to book any class from their pack. A late
        cancel or no-show uses a class.
      </p>
      <div ref={messageRef} tabIndex={-1}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>
      {types === null ? (
        !message && <p role="status">Loading…</p>
      ) : types.length === 0 ? (
        <p className="muted">No class packs yet.</p>
      ) : (
        <ul className="visit-list" aria-label="Class packs">
          {types.map((t) => (
            <li key={t.id} className="card stack" style={{ gap: "0.25rem", overflowWrap: "anywhere" }}>
              <strong>{t.name}</strong>
              <span>{describePackType(t)}</span>
              <span className="hint">{!t.active ? "Not sold now" : t.online && cardPayments ? "Sold at the desk and online" : "Sold at the desk"}</span>
              <div className="row">
                <button type="button" className="btn btn-secondary" onClick={() => start(t)}>
                  Change<span className="visually-hidden"> {t.name}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!editing && (
        <div className="row">
          <button type="button" className="btn" onClick={() => start(null)}>
            Add a class pack
          </button>
        </div>
      )}
      {editing && form && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="cp-form">
          <h3 id="cp-form" ref={heading} tabIndex={-1}>
            {editing === "new" ? "New class pack" : `Change ${form.name || "class pack"}`}
          </h3>
          <Field label="Pack name" value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} hint="Like 10-class pack." />
          <Field label="Number of classes" type="number" inputMode="numeric" min={1} max={200} value={form.classes} onChange={(e) => set({ classes: e.target.value })} />
          <Field label="Price" inputMode="decimal" value={form.price} onChange={(e) => set({ price: e.target.value })} hint="In dollars, like 120.00." />
          <label className="choice">
            <input type="checkbox" checked={form.expires} onChange={(e) => set({ expires: e.target.checked })} />
            <span>
              <strong>Expires</strong>
              <span className="hint">Classes not used by then are kept as income.</span>
            </span>
          </label>
          {form.expires && <Field label="Days to use it, from purchase" type="number" inputMode="numeric" min={1} max={3650} value={form.days} onChange={(e) => set({ days: e.target.value })} />}
          <label className="choice">
            <input type="checkbox" checked={form.online} onChange={(e) => set({ online: e.target.checked })} />
            <span>
              <strong>Sell online on the class page</strong>
              <span className="hint">{cardPayments ? "Paid by card." : "Needs card payments: connect Stripe in Payments."}</span>
            </span>
          </label>
          <label className="choice">
            <input type="checkbox" checked={form.active} onChange={(e) => set({ active: e.target.checked })} />
            <span>
              <strong>Selling now</strong>
              <span className="hint">Turn off to stop selling it. Packs already bought still work.</span>
            </span>
          </label>
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              Save class pack
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                setEditing(null);
                setForm(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Class packs at the desk (owner, 2026-12-17): sell one, see who has classes left, email the link again, refund unused classes. */
export function ClassPacks() {
  const { business } = useCurrentBusiness();
  const [types, setTypes] = useState<PackType[]>([]);
  const [packs, setPacks] = useState<ClassPack[] | null>(null);
  const [canRefund, setCanRefund] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [sell, setSell] = useState<{ clientId: string; typeId: string; method: DeskMethod }>({ clientId: "", typeId: "", method: "cash" });
  const [refunding, setRefunding] = useState<{ id: string; method: DeskMethod } | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const messageRef = useRef<HTMLDivElement>(null);

  const load = () => {
    if (!business) return;
    classPacks
      .list(business.id, { all: showClosed })
      .then((r) => {
        setPacks(r.packs);
        setCanRefund(r.canRefund);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load class packs." }));
  };
  useEffect(load, [business, showClosed]);
  useEffect(() => {
    if (!business) return;
    classPacks.types(business.id).then((r) => setTypes(r.types.filter((t) => t.active))).catch(() => setTypes([]));
    scheduling.clients(business.id).then((x) => setClients(x.clients)).catch(() => setClients([]));
  }, [business]);
  useEffect(() => {
    if (message) messageRef.current?.focus();
  }, [message]);

  if (!business) return null;

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ kind: "success", text: await fn() });
      load();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const chosen = types.find((t) => t.id === sell.typeId);
  const active = (packs ?? []).filter((p) => p.status === "active");
  const closed = (packs ?? []).filter((p) => p.status === "closed");

  return (
    <div className="stack">
      <p>
        <Link to="/classes">
          <span aria-hidden="true">‹ </span>Group classes
        </Link>
      </p>
      <PageTitle>Class packs</PageTitle>
      <div ref={messageRef} tabIndex={-1}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>

      <section className="card stack" aria-labelledby="cpk-sell">
        <h2 id="cpk-sell">Sell a class pack</h2>
        {types.length === 0 ? (
          <p className="muted">No class packs to sell. The owner adds them in Classes and rules.</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor="cpk-client">Client</label>
              <select id="cpk-client" value={sell.clientId} onChange={(e) => setSell({ ...sell, clientId: e.target.value })}>
                <option value="">Choose a client</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <span className="hint">The pack is for this person only. Their private link is emailed to them.</span>
            </div>
            <div className="field">
              <label htmlFor="cpk-type">Pack</label>
              <select id="cpk-type" value={sell.typeId} onChange={(e) => setSell({ ...sell, typeId: e.target.value })}>
                <option value="">Choose a pack</option>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}: {describePackType(t)}
                  </option>
                ))}
              </select>
            </div>
            {chosen && chosen.priceCents > 0 && (
              <div className="field">
                <label htmlFor="cpk-method">Paid by</label>
                <select id="cpk-method" value={sell.method} onChange={(e) => setSell({ ...sell, method: e.target.value as DeskMethod })}>
                  {DESK_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="row">
              <button
                type="button"
                className="btn"
                disabled={busy || !sell.clientId || !sell.typeId}
                onClick={() =>
                  run(async () => {
                    const r = await classPacks.sell(business.id, sell);
                    const name = clients.find((c) => c.id === sell.clientId)?.name ?? "They";
                    setSell({ clientId: "", typeId: "", method: "cash" });
                    return `Sold. ${name} has ${classesWord(chosen!.classes)}.${r.emailed ? " Their private link was emailed to them." : " No email was sent: add their email address, then use Email the link."}`;
                  })
                }
              >
                Sell{chosen?.priceCents ? ` for ${formatCents(chosen.priceCents)}` : ""}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="stack" aria-labelledby="cpk-active">
        <h2 id="cpk-active">Open packs ({active.length})</h2>
        {packs === null ? (
          !message && <p role="status">Loading…</p>
        ) : active.length === 0 ? (
          <p className="muted">No open class packs.</p>
        ) : (
          <ul className="visit-list" aria-label="Open class packs">
            {active.map((p) => (
              <li key={p.id} className="card stack" style={{ gap: "0.25rem", minWidth: 0, overflowWrap: "anywhere" }}>
                <strong>
                  <Link to={`/clients/${p.clientId}`}>{p.client}</Link> · {p.name}
                </strong>
                <span>
                  {classesWord(p.left)} left of {p.classes}
                  {p.expiresOn ? ` · use by ${shortDate(p.expiresOn)}` : ""}
                </span>
                <span className="hint">
                  Bought {shortDate(p.boughtOn)}
                  {p.paidCents ? ` · ${formatCents(p.paidCents)} ${p.pay === "card" ? "by card online" : "at the desk"}` : ""}
                </span>
                {refunding?.id === p.id ? (
                  <div className="stack">
                    <p>
                      Refund the unused classes at their share of the price{p.pay === "card" ? ", back to the card" : ""}? Classes booked that haven't started are cancelled, and the pack
                      closes.
                    </p>
                    {p.pay === "desk" && (
                      <div className="field">
                        <label htmlFor={`cpk-rm-${p.id}`}>Handed back by</label>
                        <select id={`cpk-rm-${p.id}`} value={refunding.method} onChange={(e) => setRefunding({ id: p.id, method: e.target.value as DeskMethod })}>
                          {DESK_METHODS.map((m) => (
                            <option key={m.value} value={m.value}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="row">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            const r = await classPacks.refund(business.id, p.id, p.pay === "desk" ? refunding.method : undefined);
                            setRefunding(null);
                            return `Refunded ${formatCents(r.refundedCents)} for ${classesWord(r.classes)}. The pack is closed.`;
                          })
                        }
                      >
                        Refund unused classes<span className="visually-hidden"> for {p.client}</span>
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => setRefunding(null)}>
                        Keep the pack
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => run(async () => (await classPacks.sendLink(business.id, p.id), `The private link was emailed to ${p.client}.`))}
                    >
                      Email the link<span className="visually-hidden"> to {p.client}</span>
                    </button>
                    {canRefund && p.paidCents > 0 && (
                      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setRefunding({ id: p.id, method: "cash" })}>
                        Refund<span className="visually-hidden"> {p.client}'s pack</span>
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="stack" aria-labelledby="cpk-closed">
        <h2 id="cpk-closed">Closed packs</h2>
        <label className="choice">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
          <span>Show all closed packs (not just the last 60 days)</span>
        </label>
        {closed.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul className="plain-list" aria-label="Closed class packs">
            {closed.map((p) => (
              <li key={p.id} style={{ overflowWrap: "anywhere" }}>
                {p.client} · {p.name}: {classesWord(p.used)} used
                {p.refundedClasses ? `, ${classesWord(p.refundedClasses)} refunded (${formatCents(p.refundCents)})` : ""}
                {p.keptClasses ? `, ${classesWord(p.keptClasses)} expired unused` : ""}
                {p.closedOn ? `, closed ${shortDate(p.closedOn)}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
