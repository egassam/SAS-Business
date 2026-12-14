import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { formatCents, parseDollars } from "@sas/core";
import { SERVICE_GROUPS, getSpecialty, suggestedServiceGroups, teamSpecialtyChoices, type ServiceGroup } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { scheduling, type Service } from "../lib/scheduling";

const CUSTOM = "custom";

export function Services() {
  const { business } = useCurrentBusiness();
  const [services, setServices] = useState<Service[] | null>(null);
  const [teamSpecialties, setTeamSpecialties] = useState<string[]>([]);
  const [pick, setPick] = useState(CUSTOM);
  const [name, setName] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [price, setPrice] = useState("");
  const [who, setWho] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    scheduling
      .services(business.id)
      .then((r) => {
        setServices(r.services);
        setTeamSpecialties(r.teamSpecialties ?? []);
      })
      .catch(() => setServices([]));
  }, [business]);
  useEffect(load, [load]);

  const groups = useMemo(() => (business ? suggestedServiceGroups(business.templateId, teamSpecialties) : []), [business, teamSpecialties]);
  const have = useMemo(() => new Set((services ?? []).map((s) => s.name.trim().toLowerCase())), [services]);

  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");

  function choose(value: string) {
    setPick(value);
    setMessage(null);
    if (value === CUSTOM) {
      setName("");
      setWho("");
      return;
    }
    const [groupId, index] = value.split(":");
    const group = SERVICE_GROUPS.find((g) => g.id === groupId);
    const svc = group?.services[Number(index)];
    if (!group || !svc) return;
    setName(svc.name);
    setMinutes(String(svc.duration));
    setWho(group.specialty ?? "");
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const durationMinutes = Number(minutes);
    const priceCents = price.trim() ? parseDollars(price) : 0;
    if (!name.trim() || !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 720 || priceCents === null) {
      return setMessage({ kind: "error", text: "Enter a name, a length from 5 to 720 minutes and a price (or leave the price empty)." });
    }
    if (have.has(name.trim().toLowerCase())) {
      return setMessage({ kind: "error", text: `You already have a service called ${name.trim()}. Change the name to add another.` });
    }
    try {
      await api(`/api/businesses/${business!.id}/services`, { body: { name: name.trim(), durationMinutes, priceCents, specialty: who || null } });
      setMessage({ kind: "success", text: `${name.trim()} was added.` });
      setPick(CUSTOM);
      setName("");
      setPrice("");
      setWho("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  const options = (g: ServiceGroup) => (
    <optgroup key={g.id} label={g.title}>
      {g.services.map((svc, i) => {
        const added = have.has(svc.name.toLowerCase());
        return (
          <option key={svc.name} value={`${g.id}:${i}`} disabled={added}>
            {svc.name} ({svc.duration} min){added ? " (already added)" : ""}
          </option>
        );
      })}
    </optgroup>
  );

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
                {s.depositCents ? ` · ${formatCents(s.depositCents)} deposit online` : s.depositPct ? ` · ${s.depositPct}% deposit online` : ""}
              </p>
            </div>
            {canManage && (
              <div className="row">
                <ServicePrice businessId={business.id} service={s} teamSpecialties={teamSpecialties} onSaved={(text) => { setMessage({ kind: "success", text }); load(); }} />
                <RemoveService
                  businessId={business.id}
                  service={s}
                  onDone={(text, kind) => {
                    setMessage({ kind, text });
                    if (kind === "success") load();
                  }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-service-title">
          <h2 id="add-service-title">Add a service</h2>
          <div className="field">
            <label htmlFor="service-pick">Choose a service</label>
            <span id="service-pick-hint" className="hint">
              Usual services for your business and the people on your team, or make your own. You can change the name and length before adding it.
            </span>
            <select id="service-pick" aria-describedby="service-pick-hint" value={pick} onChange={(e) => choose(e.target.value)}>
              <option value={CUSTOM}>Make my own service</option>
              {groups.map((g) => options(g))}
            </select>
          </div>
          <Field
            label="Service name"
            hint={pick === CUSTOM ? "Any name you like, such as \"Signature massage\"." : undefined}
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
          <Field label="Length in minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
          <Field label="Price in dollars (optional)" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          <div className="field">
            <label htmlFor="service-who">Who does it</label>
            <span id="service-who-hint" className="hint">
              Online booking offers it only with people of this kind.
            </span>
            <select id="service-who" aria-describedby="service-who-hint" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Anyone on the team</option>
              {teamSpecialtyChoices(teamSpecialties, [who]).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
          </div>
          <button className="btn" type="submit">
            Add service
          </button>
        </form>
      )}
    </div>
  );
}

function ServicePrice({ businessId, service, teamSpecialties, onSaved }: { businessId: string; service: Service; teamSpecialties: string[]; onSaved: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState((service.priceCents / 100).toFixed(2));
  const [taxable, setTaxable] = useState(service.taxable);
  const [specialty, setSpecialty] = useState(service.specialty ?? "");
  const [depositKind, setDepositKind] = useState<"none" | "amount" | "percent">(service.depositCents ? "amount" : service.depositPct ? "percent" : "none");
  const [depositAmount, setDepositAmount] = useState(service.depositCents ? (service.depositCents / 100).toFixed(2) : "");
  const [depositPct, setDepositPct] = useState(service.depositPct ? String(service.depositPct) : "");
  const [error, setError] = useState<string | null>(null);
  const [depositError, setDepositError] = useState<string | null>(null);
  if (!open) {
    return (
      <button className="btn btn-secondary" onClick={() => setOpen(true)}>
        Change price, deposit or who does it<span className="visually-hidden"> for {service.name}</span>
      </button>
    );
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const priceCents = parseDollars(price);
    if (priceCents === null) return setError("Enter a price, like 90 or 90.00.");
    setError(null);
    setDepositError(null);
    let deposit: { kind: "none" } | { kind: "amount"; cents: number } | { kind: "percent"; pct: number } = { kind: "none" };
    if (depositKind === "amount") {
      const cents = parseDollars(depositAmount);
      if (cents === null || cents < 100) return setDepositError("Enter the deposit, like 20 or 20.00.");
      if (cents > priceCents) return setDepositError("The deposit can't be more than the price.");
      deposit = { kind: "amount", cents };
    } else if (depositKind === "percent") {
      const pct = Number(depositPct);
      if (!/^\d{1,3}$/.test(depositPct.trim()) || pct < 1 || pct > 100) return setDepositError("Enter a percent from 1 to 100.");
      deposit = { kind: "percent", pct };
    }
    try {
      await api(`/api/businesses/${businessId}/services/${service.id}`, {
        method: "PUT",
        body: { name: service.name, durationMinutes: service.durationMinutes, priceCents, taxable, specialty: specialty || null, deposit },
      });
      setOpen(false);
      onSaved(`${service.name} now costs ${formatCents(priceCents)}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate style={{ flexBasis: "100%" }}>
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
          {teamSpecialtyChoices(teamSpecialties, [service.specialty]).map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="stack">
        <legend className="legend">Deposit when booking online</legend>
        <p className="hint" id={`dep-${service.id}-hint`} style={{ margin: 0 }}>
          Paid by card when a client books online (needs Stripe connected). It comes off the price at checkout, is refunded if they cancel in time, and is kept for a late cancellation or a no-show.
        </p>
        {(["none", "amount", "percent"] as const).map((k) => (
          <label key={k} className="choice">
            <input type="radio" name={`dep-${service.id}`} checked={depositKind === k} onChange={() => setDepositKind(k)} aria-describedby={`dep-${service.id}-hint`} />
            <span>{k === "none" ? "No deposit" : k === "amount" ? "A dollar amount" : "A percent of the price"}</span>
          </label>
        ))}
        {depositKind === "amount" && <Field label="Deposit in dollars" inputMode="decimal" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} error={depositError ?? undefined} />}
        {depositKind === "percent" && <Field label="Deposit as a percent of the price" inputMode="numeric" value={depositPct} onChange={(e) => setDepositPct(e.target.value)} error={depositError ?? undefined} />}
      </fieldset>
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

/**
 * Removes a service after a confirm step. It's kept behind the scenes, so visits, sales and
 * invoices that used it keep its name; it just can't be booked or sold anymore.
 */
function RemoveService({ businessId, service, onDone }: { businessId: string; service: Service; onDone: (text: string, kind: "success" | "error") => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!confirming) {
    return (
      <button className="btn btn-danger" type="button" aria-label={`Remove ${service.name}`} onClick={() => setConfirming(true)}>
        Remove
      </button>
    );
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/api/businesses/${businessId}/services/${service.id}`, { method: "DELETE" });
      onDone(`${service.name} was removed.`, "success");
    } catch (err) {
      onDone(err instanceof ApiError ? err.message : `Couldn't remove ${service.name}.`, "error");
      setBusy(false);
      setConfirming(false);
    }
  }
  return (
    <div className="stack" role="group" aria-label={`Remove ${service.name}?`} style={{ flexBasis: "100%" }}>
      <p style={{ margin: 0 }}>
        <strong>Remove {service.name}?</strong> It won't be offered for new bookings, online booking or checkout. Visits already booked and past sales keep it.
      </p>
      <div className="row">
        <button className="btn btn-danger" type="button" onClick={remove} disabled={busy}>
          {busy ? "Removing…" : "Yes, remove it"}
        </button>
        <button className="btn btn-secondary" type="button" onClick={() => setConfirming(false)} autoFocus>
          Keep it
        </button>
      </div>
    </div>
  );
}
