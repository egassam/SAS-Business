import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getSpecialty } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { dayIn, longDate } from "../lib/dates";
import { useCurrentBusiness } from "../lib/business";
import { Alert } from "./Alert";

interface Sharing {
  shareAll: boolean;
  shareAllSource: "consent_form" | "recorded" | null;
  shareAllAt: string | null;
  people: Array<{ userId: string; name: string; specialty: string | null; access: "provider" | "shared" | null; isYou: boolean }>;
  canChange: boolean;
}

/**
 * Who can see this client's information. Each provider sees only their own clients;
 * the client's own provider records here when the client agrees to share (or the
 * client agrees on their consent form).
 */
export function ClientSharing({ businessId, clientId, clientName }: { businessId: string; clientId: string; clientName: string }) {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<Sharing | null>(null);
  const [editing, setEditing] = useState(false);
  const [shareAll, setShareAll] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const url = `/api/businesses/${businessId}/clients/${clientId}/sharing`;
  const first = clientName.split(" ")[0] ?? clientName;

  const load = useCallback(() => {
    api<Sharing>(url)
      .then((d) => {
        setData(d);
        setShareAll(d.shareAll);
        setChosen(d.people.filter((p) => p.access === "shared").map((p) => p.userId));
      })
      .catch(() => setData(null));
  }, [url]);
  useEffect(load, [load]);

  if (!data) return null;
  const others = data.people.filter((p) => !p.isYou && p.access !== "provider");
  const providers = data.people.filter((p) => p.access === "provider");
  const sharedWith = data.people.filter((p) => p.access === "shared");
  const who = (p: Sharing["people"][number]) => `${p.name}${getSpecialty(p.specialty) ? ` (${getSpecialty(p.specialty)!.title})` : ""}`;
  // A team of one: nothing to share with yet.
  if (data.people.length < 2) return null;
  const adding = (shareAll && !data.shareAll) || chosen.some((id) => !sharedWith.some((p) => p.userId === id));

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (adding && !agreed) return setMessage({ kind: "error", text: `Check the box to confirm ${first} agreed.` });
    try {
      const d = await api<Sharing>(url, { method: "PUT", body: { shareAll, sharedWith: shareAll ? [] : chosen, clientAgreed: agreed } });
      setData(d);
      setEditing(false);
      setAgreed(false);
      setMessage({ kind: "success", text: "Saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <section className="stack" aria-labelledby="sharing-title">
      <h2 id="sharing-title">Who can see {first}'s information</h2>
      <ul className="intake-status">
        <li>
          <strong>{first}'s provider{providers.length === 1 ? "" : "s"}:</strong> {providers.map(who).join(", ") || "None"}
        </li>
        <li>
          <strong>Shared with:</strong>{" "}
          {data.shareAll
            ? `everyone here${data.shareAllSource === "consent_form" ? ` (${first} agreed on their consent form${data.shareAllAt ? `, ${longDate(dayIn(data.shareAllAt, business?.timezone))}` : ""})` : ""}`
            : sharedWith.map(who).join(", ") || "nobody else"}
        </li>
      </ul>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {data.canChange && !editing && others.length > 0 && (
        <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setEditing(true)}>
          Change who can see it
        </button>
      )}
      {editing && (
        <form className="card stack" onSubmit={save} noValidate>
          <p className="hint" style={{ margin: 0 }}>
            Share only with {first}'s OK. Unchecking someone stops sharing with them; that needs no OK.
          </p>
          <label className="choice">
            <input type="checkbox" checked={shareAll} onChange={(e) => setShareAll(e.target.checked)} />
            <span>Everyone here</span>
          </label>
          {!shareAll && (
            <fieldset>
              <legend className="legend">Or only these people</legend>
              <div className="choice-list compact-list">
                {others.map((p) => (
                  <label key={p.userId} className="choice compact">
                    <input type="checkbox" checked={chosen.includes(p.userId)} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.userId] : chosen.filter((x) => x !== p.userId))} />
                    <span>{who(p)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {adding && (
            <label className="choice">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>
                <strong>{first} agreed to share their information with the people checked.</strong>
                <span className="hint">This is recorded with your name and the date.</span>
              </span>
            </label>
          )}
          <div className="row">
            <button className="btn" type="submit">
              Save
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => { setEditing(false); load(); }}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
