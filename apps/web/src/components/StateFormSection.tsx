import { AZ_PERCENTS, STATE_FORMS } from "@sas/core";
import { Field } from "./Field";

/** A state withholding form's answers as typed (numbers as text until saved). */
export interface StateW4Text {
  onFile: boolean;
  status: string;
  allowances: string;
  allowances2: string;
  allowances3: string;
  allowances4: string;
  allowanceAmount: string;
  percentBps: string;
  extra: string;
  exempt: boolean;
  locality: string;
  localExtra: string;
  rateTable: string;
}

/** The employee's state withholding form (or, for a state that uses the federal W-4, a note saying so). */
export function StateFormSection({ name, code, st, setSt, you = false }: { name: string; code: string; st: StateW4Text; setSt: (p: Partial<StateW4Text>) => void; /** Worded for the employee filling it in (the new-hire link). */ you?: boolean }) {
  const sf = STATE_FORMS[code]!;
  const id = `${you ? "hire" : "pp"}-st-${code}`;
  if (!sf.form) {
    return (
      <section className="card stack" aria-labelledby={id}>
        <h2 id={id}>{name} withholding</h2>
        <p style={{ margin: 0 }}>{sf.noForm} There's no separate state form to fill in.</p>
      </section>
    );
  }
  const isAz = code === "AZ";
  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id}>
        {name} Form {sf.form}
      </h2>
      <label className="choice">
        <input type="checkbox" checked={st.onFile} onChange={() => setSt({ onFile: !st.onFile })} />
        <span>
          <strong>{you ? `Fill in Form ${sf.form}` : `They filled out Form ${sf.form}`}</strong>
          <span className="hint">{sf.noForm}</span>
        </span>
      </label>
      {st.onFile && (
        <>
          {sf.statuses.length > 0 && (
            <div className="field">
              <label htmlFor={`${id}-status`}>{sf.statusLabel ?? "Filing status"} on Form {sf.form}</label>
              <select id={`${id}-status`} value={st.status} onChange={(e) => setSt({ status: e.target.value })}>
                <option value="">Choose</option>
                {sf.statuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {isAz && !st.exempt && (
            <div className="field">
              <label htmlFor={`${id}-pct`}>Percentage chosen on Form A-4</label>
              <select id={`${id}-pct`} value={st.percentBps} onChange={(e) => setSt({ percentBps: e.target.value })}>
                <option value="">Choose</option>
                {AZ_PERCENTS.map((p) => (
                  <option key={p} value={String(p)}>
                    {(p / 100).toFixed(1)}%
                  </option>
                ))}
              </select>
            </div>
          )}
          {sf.fields.some((x) => x.field === "rateTable") && (
            <div className="field">
              <label htmlFor={`${id}-rate`}>{sf.fields.find((x) => x.field === "rateTable")!.label}</label>
              <select id={`${id}-rate`} aria-describedby={`${id}-rate-hint`} value={st.rateTable} onChange={(e) => setSt({ rateTable: e.target.value })}>
                <option value="">None (go by filing status)</option>
                {["A", "B", "C", "D", "E"].map((r) => (
                  <option key={r} value={r}>
                    Rate {r}
                  </option>
                ))}
              </select>
              <p className="hint" id={`${id}-rate-hint`}>
                {sf.fields.find((x) => x.field === "rateTable")!.hint}
              </p>
            </div>
          )}
          {sf.fields.some((x) => x.field !== "percent" && x.field !== "rateTable") && (
            <div className="field-pair">
              {sf.fields.map((x) =>
                x.field === "allowances" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances} hint={x.hint} onChange={(e) => setSt({ allowances: e.target.value })} />
                ) : x.field === "allowances2" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances2} hint={x.hint} onChange={(e) => setSt({ allowances2: e.target.value })} />
                ) : x.field === "allowances3" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances3} hint={x.hint} onChange={(e) => setSt({ allowances3: e.target.value })} />
                ) : x.field === "allowances4" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances4} hint={x.hint} onChange={(e) => setSt({ allowances4: e.target.value })} />
                ) : x.field === "allowanceCents" ? (
                  <Field key={x.field} label={x.label} inputMode="decimal" value={st.allowanceAmount} hint={x.hint} onChange={(e) => setSt({ allowanceAmount: e.target.value })} />
                ) : null,
              )}
            </div>
          )}
          {sf.localExtra && st.locality && <Field label={`${sf.localExtra}, $ per paycheck`} inputMode="decimal" value={st.localExtra} onChange={(e) => setSt({ localExtra: e.target.value })} />}
          {sf.extra && <Field label={`Extra ${name} withholding ($ per paycheck)`} inputMode="decimal" value={st.extra} onChange={(e) => setSt({ extra: e.target.value })} />}
          {sf.exempt && (
            <label className="choice">
              <input type="checkbox" checked={st.exempt} onChange={() => setSt({ exempt: !st.exempt })} />
              <span>
                <strong>{isAz ? (you ? "I choose zero withholding" : "They chose zero withholding") : you ? `I claim exempt on Form ${sf.form}` : `They claimed exempt on Form ${sf.form}`}</strong>
                <span className="hint">{you ? `No ${name} income tax is taken out. Only if you qualify, and only for this year.` : `No ${name} income tax is taken out. Check with them each year that it still applies.`}</span>
              </span>
            </label>
          )}
        </>
      )}
      {sf.localities && sf.localities.length > 6 && (
        <div className="field">
          <label htmlFor={`${id}-local`}>{sf.localityLabel ?? "Local income tax"}</label>
          <select id={`${id}-local`} value={st.locality} required={sf.localityRequired} onChange={(e) => setSt({ locality: e.target.value })}>
            <option value="">Choose</option>
            {sf.localities.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {sf.localities && sf.localities.length <= 6 && (
        <fieldset className="stack">
          <legend className="legend">{sf.localityLabel ?? "Local income tax"}</legend>
          {sf.localities.map((l) => (
            <label className="choice" key={l.id}>
              <input type="radio" name={`${id}-local`} checked={st.locality === l.id} onChange={() => setSt({ locality: l.id })} />
              <span>
                <strong>{l.label}</strong>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}
