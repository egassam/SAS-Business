import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { MODULES, MODULE_ICONS, type ModuleId } from "../lib/meta";

export function Modules() {
  const { business, reload } = useCurrentBusiness();
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  // Filled in once per business: a background refresh of its details must not undo ticks.
  useEffect(() => {
    if (business) setSelected(business.modules);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id]);

  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/businesses/${business!.id}/modules`, { method: "PUT", body: { modules: selected } });
      setMessage({ kind: "success", text: "Your tools were saved." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="Turn tools on or off for your business. Your data stays when a tool is off.">Modules</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!canManage && <Alert kind="info">Only the owner can change which tools are on.</Alert>}
      <form onSubmit={save} className="stack">
        <fieldset disabled={!canManage}>
          <legend className="visually-hidden">Tools</legend>
          <div className="choice-list">
            {Object.values(MODULES).map((m) => (
              <label key={m.id} className="choice">
                <input
                  type="checkbox"
                  checked={selected.includes(m.id)}
                  onChange={(e) => setSelected(e.target.checked ? [...selected, m.id] : selected.filter((x) => x !== m.id))}
                />
                <span>
                  <strong>
                    <span aria-hidden="true">{MODULE_ICONS[m.id as ModuleId]} </span>
                    {m.name}
                  </strong>
                  <span className="hint">{m.summary}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {canManage && (
          <button className="btn" type="submit">
            Save tools
          </button>
        )}
      </form>
    </div>
  );
}
