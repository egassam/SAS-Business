import { useState } from "react";
import { kindsFor } from "@sas/core";
import { Field } from "./Field";

/**
 * The kind of business, at sign-up: each individual kind under its heading (owner, 2026-12-24: "broken down so the person
 * can see the individual business types under the headings"), with a search for the impatient.
 */
export function BusinessKindPicker({ name, value, onChange }: { name: string; value: string; onChange: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const groups = kindsFor(search);
  const found = groups.reduce((n, g) => n + g.kinds.filter((k) => k.id !== "other").length, 0);
  // A choice stays visible even when the search would hide it.
  const all = search.trim() && value && !groups.some((g) => g.kinds.some((k) => k.id === value)) ? kindsFor("").flatMap((g) => g.kinds).filter((k) => k.id === value) : [];
  return (
    <div className="stack">
      <Field label="Search" type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} hint="Type what you do, like karate, lashes or piano. Or look through the list below." />
      <p role="status" className="hint" style={{ margin: 0 }}>
        {search.trim() ? (found ? `${found} ${found === 1 ? "match" : "matches"}.` : "No match. Try another word, or choose Something else.") : ""}
      </p>
      <fieldset>
        <legend className="legend">What kind of business is {name}?</legend>
        {[...(all.length ? [{ template: { id: "chosen", name: "Your choice" }, kinds: all }] : []), ...groups].map((g) => (
          <div key={g.template.id} role="group" aria-labelledby={`kind-${g.template.id}`} className="kind-group">
            <h2 id={`kind-${g.template.id}`}>{g.template.name}</h2>
            <div className="choice-list">
              {g.kinds.map((k) => (
                <label key={k.id} className="choice compact">
                  <input type="radio" name="kind" value={k.id} checked={value === k.id} onChange={() => onChange(k.id)} />
                  <span>{k.name}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </fieldset>
    </div>
  );
}
