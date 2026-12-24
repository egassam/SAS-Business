import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { formatCents } from "@sas/core";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { getTemplate } from "../lib/meta";
import { balances as balanceApi, type ClientBalance } from "../lib/pos";
import { scheduling, type Client } from "../lib/scheduling";

export function Clients() {
  const { business } = useCurrentBusiness();
  const [clients, setClients] = useState<Client[] | null>(null);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"all" | "owes" | "credit">("all");
  const [balances, setBalances] = useState<Map<string, ClientBalance> | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [nameError, setNameError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string; id?: string } | null>(null);
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(params.get("add") === "1");
  const nameRef = useRef<HTMLInputElement>(null);
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const words = getTemplate(business?.templateId ?? "")?.vocabulary ?? { customer: "client", customers: "clients" };
  const title = words.customers.charAt(0).toUpperCase() + words.customers.slice(1);

  const load = useCallback(() => {
    if (!business) return;
    scheduling
      .clients(business.id)
      .then((r) => setClients(r.clients))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
    if (business.permissions.includes("sales:write") || business.permissions.includes("finance:read")) {
      balanceApi
        .list(business.id)
        .then((r) => setBalances(new Map(r.balances.map((b) => [b.clientId, b]))))
        .catch(() => setBalances(null));
    }
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!name.trim()) return setNameError("Enter a name.");
    setNameError(undefined);
    try {
      const r = await api<{ id: string }>(`/api/businesses/${business!.id}/clients`, { body: { name: name.trim(), phone, email } });
      setMessage({ kind: "success", text: `${name.trim()} was added.`, id: r.id });
      setName("");
      setPhone("");
      setEmail("");
      nameRef.current?.focus(); // ready for the next one
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  const open = () => {
    setMessage(null);
    setAdding(true);
    setTimeout(() => nameRef.current?.focus(), 0);
  };
  const close = () => {
    setAdding(false);
    setNameError(undefined);
    setTimeout(() => openButtonRef.current?.focus(), 0);
  };
  const filtering = search.trim() !== "" || show !== "all";
  const shown = (clients ?? [])
    .filter((c) => `${c.name} ${c.phone} ${c.email} ${c.parentName ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))
    .filter((c) => show === "all" || (show === "owes" ? (balances?.get(c.id)?.owedCents ?? 0) > 0 : (balances?.get(c.id)?.creditCents ?? 0) > 0));
  const shownTotal = show === "all" ? 0 : shown.reduce((t, c) => t + ((show === "owes" ? balances?.get(c.id)?.owedCents : balances?.get(c.id)?.creditCents) ?? 0), 0);

  return (
    <div className="stack">
      <PageTitle>{title}</PageTitle>
      {message && (
        <Alert kind={message.kind}>
          {message.text}
          {message.id && (
            <>
              {" "}
              <Link to={`/clients/${message.id}`}>Open their page</Link>
            </>
          )}
        </Alert>
      )}
      {adding ? (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-client-title">
          <h2 id="add-client-title">Add a {words.customer}</h2>
          <Field ref={nameRef} label="Name" value={name} onChange={(e) => setName(e.target.value)} error={nameError} autoComplete="off" />
          <div className="field-pair">
            <Field label="Phone (optional)" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" />
            <Field label="Email (optional)" type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
          </div>
          <div className="row">
            <button className="btn" type="submit">
              Add {words.customer}
            </button>
            <button className="btn btn-secondary" type="button" onClick={close}>
              Done
            </button>
          </div>
        </form>
      ) : (
        <button ref={openButtonRef} className="btn btn-block" onClick={open}>
          <span aria-hidden="true">+ </span>Add a {words.customer}
        </button>
      )}
      <section className="stack" aria-labelledby="client-list-title">
        <h2 id="client-list-title" className="visually-hidden">
          All {words.customers}
        </h2>
        <div className="field-pair">
          <Field label="Search clients" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          {balances && (
            <div className="field">
              <label htmlFor="client-show">Show</label>
              <select id="client-show" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
                <option value="all">All {words.customers}</option>
                <option value="owes">Owes you money</option>
                <option value="credit">Has account credit</option>
              </select>
            </div>
          )}
        </div>
        {!clients ? (
          <p role="status">Loading…</p>
        ) : (
          <>
            <p className="muted" role="status">
              {filtering ? `${shown.length} of ${clients.length} shown` : `${clients.length} ${clients.length === 1 ? words.customer : words.customers}`}
              {show === "owes" && `, owing you ${formatCents(shownTotal)} in all`}
              {show === "credit" && `, with ${formatCents(shownTotal)} in credit in all`}
            </p>
            <ul className="visit-list">
              {shown.map((c) => (
                <li key={c.id}>
                  <Link className="card more-link" to={`/clients/${c.id}`}>
                    <strong>{c.name}</strong>
                    {(c.phone || c.email || c.parentName) && <span className="hint">{[c.parentName ? `Parent: ${c.parentName}` : "", c.phone, c.email].filter(Boolean).join(" · ")}</span>}
                    <BalanceBadges b={balances?.get(c.id)} />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <p className="hint">
        <span aria-hidden="true">🔒 </span>Names and contact details are encrypted, and every view is recorded in the activity log.
      </p>
    </div>
  );
}

/** "Owes $40.00" and "Credit $25.00" under a client's name, when they have either. */
function BalanceBadges({ b }: { b: ClientBalance | undefined }) {
  if (!b || (b.owedCents <= 0 && b.creditCents <= 0)) return null;
  return (
    <span className="client-balances">
      {b.owedCents > 0 && <span className="badge badge-warn">Owes {formatCents(b.owedCents)}</span>}
      {b.creditCents > 0 && <span className="badge">Credit {formatCents(b.creditCents)}</span>}
    </span>
  );
}
