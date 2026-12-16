import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { WAITLIST_TIMES, describeWaitlistTimes } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, shortDate, todayIn } from "../lib/dates";
import { scheduling, type Client, type Service, type StaffMember } from "../lib/scheduling";
import { waitlist, type WaitlistEntry, type WaitlistSettings } from "../lib/waitlist";

type Message = { kind: "success" | "error"; text: string } | null;

const CUTOFFS = [1, 2, 3, 4, 6, 12, 24];

/**
 * The waitlist (owner, 2026-12-11): who's waiting for a time, adding one of your clients, and (owner) turning
 * it on and choosing how late an opening is still offered. When a visit is cancelled or moved, everyone who
 * fits is emailed at once, and the first to book gets it.
 */
export function Waitlist() {
  const { business } = useCurrentBusiness();
  const [settings, setSettings] = useState<WaitlistSettings | null>(null);
  const [entries, setEntries] = useState<WaitlistEntry[] | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [adding, setAdding] = useState(false);
  const today = todayIn(business?.timezone);
  const [form, setForm] = useState({ clientId: "", serviceId: "", staffUserId: "", fromDate: today, toDate: addDays(today, 13), times: [] as string[] });
  const [busy, setBusy] = useState(false);
  const addRef = useRef<HTMLHeadingElement>(null);
  const canWrite = business?.permissions.includes("schedule:write") ?? false;

  const load = useCallback(() => {
    if (!business) return;
    waitlist.settings(business.id).then(setSettings).catch(() => setSettings(null));
    waitlist
      .list(business.id)
      .then((r) => setEntries(r.entries))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the waitlist." }));
  }, [business]);
  useEffect(load, [load]);

  useEffect(() => {
    if (!business || !adding) return;
    scheduling.clients(business.id).then((r) => setClients(r.clients)).catch(() => setClients([]));
    scheduling.services(business.id).then((r) => setServices(r.services)).catch(() => setServices([]));
    scheduling.staff(business.id).then((r) => setStaff(r.staff.filter((s) => s.role !== "bookkeeper" && s.role !== "accountant" && s.role !== "front_desk"))).catch(() => setStaff([]));
    addRef.current?.focus();
  }, [business, adding]);

  if (!business) return null;

  async function saveSettings(next: { enabled: boolean; cutoffHours: number }) {
    setMessage(null);
    const before = settings;
    setSettings((s) => (s ? { ...s, ...next } : s));
    try {
      await waitlist.saveSettings(business!.id, next);
      setMessage({ kind: "success", text: next.enabled ? `Waitlist on. Openings are offered up to ${next.cutoffHours} hour${next.cutoffHours === 1 ? "" : "s"} before they start.` : "Waitlist off." });
    } catch (e) {
      setSettings(before);
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not save." });
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!form.clientId || !form.serviceId) {
      setMessage({ kind: "error", text: !form.clientId ? "Choose a client." : "Choose a service." });
      return;
    }
    setBusy(true);
    try {
      await waitlist.add(business!.id, { ...form, staffUserId: form.staffUserId || null });
      setAdding(false);
      setForm((f) => ({ ...f, clientId: "", times: [] }));
      setMessage({ kind: "success", text: "Added to the waitlist." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add them." });
    } finally {
      setBusy(false);
    }
  }

  async function remove(entry: WaitlistEntry) {
    setMessage(null);
    try {
      await waitlist.remove(business!.id, entry.id);
      setMessage({ kind: "success", text: `${entry.name} is off the waitlist.` });
      load();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not remove them." });
    }
  }

  const range = (e: WaitlistEntry) => (e.fromDate === e.toDate ? shortDate(e.fromDate) : `${shortDate(e.fromDate)} – ${shortDate(e.toDate)}`);

  return (
    <div className="stack">
      <PageTitle>Waitlist</PageTitle>
      <p className="hint">
        When a visit is cancelled or moved, everyone waiting who fits is emailed at once with a link to book it. The first to book gets it. Clients can join from your booking page
        when no time works.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {settings && !settings.bookingEnabled && (
        <Alert kind="info">
          The waitlist uses your online booking page. <Link to="/online-booking">Turn on online booking</Link> first.
        </Alert>
      )}

      {settings?.canManage && (
        <section className="card stack" aria-labelledby="wl-settings">
          <h2 id="wl-settings">Settings</h2>
          <label className="choice">
            <input type="checkbox" checked={settings.enabled} onChange={(e) => saveSettings({ enabled: e.target.checked, cutoffHours: settings.cutoffHours })} />
            <span>
              <strong>Use a waitlist</strong>
              <span className="hint">Shows "Join the waitlist" on your booking page and offers openings by email.</span>
            </span>
          </label>
          <div className="field">
            <label htmlFor="wl-cutoff">Offer openings up to</label>
            <select id="wl-cutoff" value={settings.cutoffHours} onChange={(e) => saveSettings({ enabled: settings.enabled, cutoffHours: Number(e.target.value) })}>
              {CUTOFFS.map((h) => (
                <option key={h} value={h}>
                  {h} hour{h === 1 ? "" : "s"} before
                </option>
              ))}
            </select>
          </div>
        </section>
      )}
      {settings && !settings.canManage && !settings.enabled && <Alert kind="info">The waitlist is off. The owner can turn it on here.</Alert>}

      {canWrite && !adding && (
        <button className="btn" type="button" onClick={() => setAdding(true)}>
          Add a client to the waitlist
        </button>
      )}

      {adding && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="wl-add">
          <h2 id="wl-add" ref={addRef} tabIndex={-1}>
            Add a client
          </h2>
          <div className="field">
            <label htmlFor="wl-client">Client</label>
            <select id="wl-client" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })}>
              <option value="">Choose a client</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="wl-service">Service</label>
            <select id="wl-service" value={form.serviceId} onChange={(e) => setForm({ ...form, serviceId: e.target.value })}>
              <option value="">Choose a service</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.durationMinutes} min)
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="wl-staff">With</label>
            <select id="wl-staff" value={form.staffUserId} onChange={(e) => setForm({ ...form, staffUserId: e.target.value })}>
              <option value="">Anyone</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
            <Field label="From" type="date" min={today} value={form.fromDate} onChange={(e) => e.target.value && setForm({ ...form, fromDate: e.target.value })} />
            <Field label="To" type="date" min={form.fromDate} value={form.toDate} onChange={(e) => e.target.value && setForm({ ...form, toDate: e.target.value })} />
          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">What times work?</legend>
            <span className="hint">Leave all unticked for any time.</span>
            <div className="choice-list">
              {WAITLIST_TIMES.map((t) => (
                <label key={t.id} className="choice">
                  <input
                    type="checkbox"
                    checked={form.times.includes(t.id)}
                    onChange={(e) => setForm({ ...form, times: e.target.checked ? [...form.times, t.id] : form.times.filter((x) => x !== t.id) })}
                  />
                  <span>
                    <strong>{t.label}</strong>
                    <span className="hint">{t.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="hint">Openings are emailed to the address on the client's record.</p>
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? "Adding…" : "Add to the waitlist"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="stack" aria-labelledby="wl-list">
        <h2 id="wl-list">Waiting{entries ? ` (${entries.length})` : ""}</h2>
        {!entries ? (
          <p role="status">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="muted">Nobody is waiting.</p>
        ) : (
          <ul className="visit-list">
            {entries.map((e) => (
              <li key={e.id} className="card stack" style={{ gap: "0.25rem" }}>
                <strong>{e.clientId && e.clientVisible ? <Link to={`/clients/${e.clientId}`}>{e.name}</Link> : e.name}</strong>
                <span>
                  {e.serviceName} · {range(e)} · {describeWaitlistTimes(e.times)} · {e.staffName ? `with ${e.staffName}` : "anyone"}
                </span>
                <span className="hint">
                  {e.source === "online" ? `Joined online${e.email ? ` · ${e.email}` : ""}${e.phone ? ` · ${e.phone}` : ""}` : "Added by staff"}
                  {e.offers ? ` · ${e.offers} opening${e.offers === 1 ? "" : "s"} offered` : ""}
                  {!e.hasEmail && " · No email on file, so openings can't be sent"}
                </span>
                {canWrite && (
                  <div>
                    <button className="btn btn-secondary" type="button" onClick={() => remove(e)}>
                      Remove {e.name}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
