import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { getTemplate } from "../lib/meta";
import { scheduling, type Client } from "../lib/scheduling";

export function Clients() {
  const { business } = useCurrentBusiness();
  const [clients, setClients] = useState<Client[] | null>(null);
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [nameError, setNameError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const words = getTemplate(business?.templateId ?? "")?.vocabulary ?? { customer: "client", customers: "clients" };
  const title = words.customers.charAt(0).toUpperCase() + words.customers.slice(1);

  const load = useCallback(() => {
    if (!business) return;
    scheduling
      .clients(business.id)
      .then((r) => setClients(r.clients))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!name.trim()) return setNameError("Enter a name.");
    setNameError(undefined);
    try {
      await api(`/api/businesses/${business!.id}/clients`, { body: { name, phone, email } });
      setMessage({ kind: "success", text: `${name} was added.` });
      setName("");
      setPhone("");
      setEmail("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  const shown = (clients ?? []).filter((c) => `${c.name} ${c.phone} ${c.email}`.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="stack">
      <PageTitle sub="Names and contact details are encrypted, and every view is recorded in the activity log.">{title}</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-client-title">
        <h2 id="add-client-title">Add a {words.customer}</h2>
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} error={nameError} autoComplete="off" />
        <Field label="Phone (optional)" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" />
        <Field label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        <button className="btn" type="submit">
          Add {words.customer}
        </button>
      </form>
      <section className="stack" aria-labelledby="client-list-title">
        <h2 id="client-list-title">All {words.customers}</h2>
        <Field label="Search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        {!clients ? (
          <p role="status">Loading…</p>
        ) : (
          <>
            <p className="muted" role="status">
              {shown.length} of {clients.length} shown
            </p>
            <ul className="visit-list">
              {shown.map((c) => (
                <li key={c.id}>
                  <Link className="card more-link" to={`/clients/${c.id}`}>
                    <strong>{c.name}</strong>
                    {(c.phone || c.email) && <span className="hint">{[c.phone, c.email].filter(Boolean).join(" · ")}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
