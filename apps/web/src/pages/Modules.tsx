import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { getBusinessKind, MENU_EXTRAS, MODULE_KIND, PART_KINDS, defaultMenuOff, type PartKind } from "@sas/core";
import { useCurrentBusiness } from "../lib/business";
import { MODULES, MODULE_ICONS, getTemplate, type ModuleId } from "../lib/meta";

/**
 * Every tool and part of the app, under the kind of business it belongs to (owner, 2026-12-24). Tools (modules) and
 * parts (menu extras) are saved separately but look the same here: on, or off.
 */
export function Modules() {
  const { business, reload } = useCurrentBusiness();
  const [selected, setSelected] = useState<string[]>([]);
  const [off, setOff] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  // Filled in once per business: a background refresh of its details must not undo ticks.
  useEffect(() => {
    if (business) {
      setSelected(business.modules);
      setOff(business.menuOff);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id]);

  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");
  const template = getTemplate(business.templateId);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/businesses/${business!.id}/modules`, { method: "PUT", body: { modules: selected, menuOff: off } });
      setMessage({ kind: "success", text: "Your tools were saved." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  function usual() {
    if (!template) return;
    setSelected([...template.defaultModules]);
    setOff(defaultMenuOff(template));
    setMessage({ kind: "info", text: "The usual ones are checked. Look them over, then tap Save tools." });
  }

  const inKind = (kind: PartKind) => [
    ...Object.values(MODULES)
      .filter((m) => MODULE_KIND[m.id] === kind)
      .map((m) => ({
        id: m.id as string, icon: MODULE_ICONS[m.id as ModuleId], name: m.name, summary: m.summary, on: selected.includes(m.id),
        set: (on: boolean) => setSelected(on ? [...selected, m.id] : selected.filter((x) => x !== m.id)),
      })),
    ...MENU_EXTRAS.filter((x) => x.kind === kind && (x.id !== "insurance" || business.hipaa)).map((x) => ({
      id: x.id as string, icon: x.icon, name: x.name, summary: x.summary, on: !off.includes(x.id),
      set: (on: boolean) => setOff(on ? off.filter((o) => o !== x.id) : [...off, x.id]),
    })),
  ];

  return (
    <div className="stack">
      <PageTitle sub="Turn on what your business uses, sorted by kind of business. You can mix them. Your data stays when something is off.">Modules</PageTitle>
      {!canManage && <Alert kind="info">Only the owner can change which tools are on.</Alert>}
      {template && (
        <div className="card stack">
          <p style={{ margin: 0 }}>
            Your business type: <strong>{template.name}</strong>
            {business.kindId && getBusinessKind(business.kindId)?.name !== template.name && ` (${getBusinessKind(business.kindId)?.name})`}
          </p>
          {canManage && (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={usual}>
              Check the usual ones for my type
            </button>
          )}
        </div>
      )}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <form onSubmit={save} className="stack">
        {PART_KINDS.map((k) => (
          <fieldset key={k.id} disabled={!canManage}>
            <legend className="legend">{k.name}</legend>
            <p className="hint">{k.hint}</p>
            <div className="choice-list">
              {inKind(k.id).map((x) => (
                <label key={x.id} className="choice">
                  <input type="checkbox" checked={x.on} onChange={(e) => x.set(e.target.checked)} />
                  <span>
                    <strong>
                      <span aria-hidden="true">{x.icon} </span>
                      {x.name}
                    </strong>
                    <span className="hint">{x.summary}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {canManage && (
          <button className="btn" type="submit">
            Save tools
          </button>
        )}
      </form>
    </div>
  );
}
