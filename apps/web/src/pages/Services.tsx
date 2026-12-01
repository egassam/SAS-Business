import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatCents, parseDollars } from "@sas/core";
import { SPECIALTIES, getSpecialty } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { scheduling, type Service } from "../lib/scheduling";

export function Services() {
  const { business } = useCurrentBusiness();
  const [services, setServices] = useState<Service[] | null>(null);
  const [name, setName] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [price, setPrice] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    scheduling.services(business.id).then((r) => setServices(r.services)).catch(() => setServices([]));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const durationMinutes = Number(minutes);
    const priceCents = Math.round(Number(price || "0") * 100);
    if (!name.trim() || !Number.isInteger(durationMinutes) || durationMinutes < 5 || Number.isNaN(priceCents)) {
      return setMessage({ kind: "error", text: "Enter a name, a length in minutes (5 or more) and a price." });
    }
    try {
      await api(`/api/businesses/${business!.id}/services`, { body: { name, durationMinutes, priceCents } });
      setMessage({ kind: "success", text: `${name} was added.` });
      setName("");
      setPrice("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="What clients can book, and how long each takes.">Services</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <ul className="visit-list">
        {(services ?? []).map((s) => (
          <li key={s.id} className="card stack">
            <div>
              <strong>{s.name}</strong>
              <p className="hint" style={{ margin: 0 }}>
                {s.durationMinutes} minutes · {s.priceCents ? formatCents(s.priceCents) : "no price set"}
                {s.taxable ? " · taxable" : ""}
                {s.specialty ? ` · ${getSpecialty(s.specialty)?.field ?? ""}` : ""}
              </p>
            </div>
            {canManage && <ServicePrice businessId={business.id} service={s} onSaved={(text) => { setMessage({ kind: "success", text }); load(); }} />}
          </li>
        ))}
      </ul>
      {canManage && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-service-title">
          <h2 id="add-service-title">Add a service</h2>
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <Field label="Length in minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
          <Field label="Price in dollars (optional)" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          <button className="btn" type="submit">
            Add service
          </button>
        </form>
      )}
    </div>
  );
}

function ServicePrice({ businessId, service, onSaved }: { businessId: string; service: Service; onSaved: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState((service.priceCents / 100).toFixed(2));
  const [taxable, setTaxable] = useState(service.taxable);
  const [specialty, setSpecialty] = useState(service.specialty ?? "");
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button className="btn btn-secondary" onClick={() => setOpen(true)}>
        Change price or who does it<span className="visually-hidden"> for {service.name}</span>
      </button>
    );
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const priceCents = parseDollars(price);
    if (priceCents === null) return setError("Enter a price, like 90 or 90.00.");
    try {
      await api(`/api/businesses/${businessId}/services/${service.id}`, {
        method: "PUT",
        body: { name: service.name, durationMinutes: service.durationMinutes, priceCents, taxable, specialty: specialty || null },
      });
      setOpen(false);
      onSaved(`${service.name} now costs ${formatCents(priceCents)}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate>
      <Field label={`Price of ${service.name} in dollars`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} error={error ?? undefined} />
      <label className="choice">
        <input type="checkbox" checked={taxable} onChange={(e) => setTaxable(e.target.checked)} />
        <span>Charge sales tax on this service</span>
      </label>
      <div className="field">
        <label htmlFor={`who-${service.id}`}>Who does it</label>
        <span id={`who-${service.id}-hint`} className="hint">
          Online booking offers it only with people of this kind.
        </span>
        <select id={`who-${service.id}`} aria-describedby={`who-${service.id}-hint`} value={specialty} onChange={(e) => setSpecialty(e.target.value)}>
          <option value="">Anyone on the team</option>
          {SPECIALTIES.map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <button className="btn" type="submit">
          Save
        </button>
        <button className="btn btn-secondary" type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
