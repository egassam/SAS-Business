import { useCallback, useEffect, useState, type FormEvent } from "react";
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
          <li key={s.id} className="card">
            <strong>{s.name}</strong>
            <p className="hint" style={{ margin: 0 }}>
              {s.durationMinutes} minutes{s.priceCents ? ` · $${(s.priceCents / 100).toFixed(2)}` : ""}
            </p>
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
