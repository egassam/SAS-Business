import { useEffect, useRef, useState, type FormEvent } from "react";
import { MEMBERSHIP_PERIODS, PLAN_ACCESS, PLAN_FAMILY, PLAN_CLASSES, MAX_HOUSEHOLD, describePlan, formatCents, parseDollars, planTerms, validatePlan, type PlanFamily } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { memberships, type MembershipPlan, type PlanBody } from "../lib/memberships";

/** The plan form as typed: money as text, extras as switches (all off until the owner turns them on). */
interface Form {
  name: string;
  access: PlanBody["access"];
  visitsPerMonth: string;
  period: PlanBody["period"];
  price: string;
  signupOn: boolean;
  signupFee: string;
  termOn: boolean;
  minTermMonths: string;
  earlyFee: string;
  discountOn: boolean;
  discountPercent: string;
  family: PlanFamily;
  addon: string;
  maxPeople: string;
  taxable: boolean;
  active: boolean;
  online: boolean;
  classes: PlanBody["classes"];
}

const EMPTY: Form = {
  name: "", access: "unlimited", visitsPerMonth: "8", period: "month", price: "", signupOn: false, signupFee: "", termOn: false, minTermMonths: "12", earlyFee: "",
  discountOn: false, discountPercent: "10", family: "none", addon: "", maxPeople: "4", taxable: false, active: true, online: false, classes: "none",
};

const dollars = (c: number) => (c ? (c / 100).toFixed(2) : "");

function fromPlan(p: MembershipPlan): Form {
  return {
    name: p.name, access: p.access, visitsPerMonth: String(p.visitsPerMonth ?? 8), period: p.period, price: dollars(p.priceCents) || "0.00",
    signupOn: p.signupFeeCents > 0, signupFee: dollars(p.signupFeeCents), termOn: p.minTermMonths > 0, minTermMonths: String(p.minTermMonths || 12),
    earlyFee: dollars(p.earlyCancelFeeCents), discountOn: p.discountPercent > 0, discountPercent: String(p.discountPercent || 10), family: p.family,
    addon: dollars(p.addonCents), maxPeople: String(p.maxPeople > 1 ? p.maxPeople : 4), taxable: p.taxable, active: p.active, online: p.online, classes: p.classes,
  };
}

/** What the form means, or the first problem with it. */
function toBody(f: Form): { body: PlanBody } | { problem: string } {
  const money = (t: string, what: string): number | string => {
    const c = parseDollars(t || "");
    return c === null ? `Enter ${what} in dollars, like 49.00.` : c;
  };
  const price = money(f.price, "the price");
  if (typeof price === "string") return { problem: price };
  const signup = f.signupOn ? money(f.signupFee, "the sign-up fee") : 0;
  if (typeof signup === "string") return { problem: signup };
  const early = f.termOn && f.earlyFee ? money(f.earlyFee, "the early-cancel fee") : 0;
  if (typeof early === "string") return { problem: early };
  const addon = f.family === "addon" ? money(f.addon, "the price for each extra person") : 0;
  if (typeof addon === "string") return { problem: addon };
  if (f.signupOn && signup === 0) return { problem: "Enter the sign-up fee, or turn it off." };
  const body: PlanBody = {
    name: f.name.trim(), access: f.access, visitsPerMonth: f.access === "visits" ? Number(f.visitsPerMonth) || null : null, period: f.period, priceCents: price,
    signupFeeCents: signup, minTermMonths: f.termOn ? Number(f.minTermMonths) || 0 : 0, earlyCancelFeeCents: early,
    discountPercent: f.discountOn ? Number(f.discountPercent) || 0 : 0, family: f.family, addonCents: addon, maxPeople: f.family === "none" ? 1 : Number(f.maxPeople) || 0,
    taxable: f.taxable, active: f.active, online: f.online, classes: f.classes,
  };
  const problem = validatePlan(body);
  return problem ? { problem } : { body };
}

/** Membership plans (owner): unlimited or a set number of visits a month, monthly or yearly, with optional extras. */
export function MembershipPlans() {
  const { business } = useCurrentBusiness();
  const [plans, setPlans] = useState<MembershipPlan[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const formHeading = useRef<HTMLHeadingElement>(null);

  const load = () => {
    if (!business) return;
    memberships
      .plans(business.id)
      .then((r) => setPlans(r.plans))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load plans." }));
  };
  useEffect(load, [business]);
  useEffect(() => {
    if (editing) formHeading.current?.focus();
  }, [editing]);

  if (!business) return null;
  if (!business.permissions.includes("business:manage")) return <Alert kind="info">Only the owner makes membership plans.</Alert>;

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const preview = toBody(form);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const r = toBody(form);
    if ("problem" in r) return setMessage({ kind: "error", text: r.problem });
    setBusy(true);
    try {
      if (editing === "new") await memberships.addPlan(business!.id, r.body);
      else await memberships.savePlan(business!.id, editing!, r.body);
      setMessage({ kind: "success", text: editing === "new" ? `${r.body.name} is ready to sign members up.` : `${r.body.name} is saved. Members already on it keep the price they signed up at.` });
      setEditing(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the plan." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle>Membership plans</PageTitle>
      <p className="hint">Each extra (sign-up fee, minimum term, discount, household members, sales tax) is off until you turn it on.</p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {!editing && (
        <button
          className="btn"
          type="button"
          onClick={() => {
            setForm(EMPTY);
            setEditing("new");
          }}
        >
          Make a plan
        </button>
      )}

      {editing && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="plan-form">
          <h2 id="plan-form" ref={formHeading} tabIndex={-1}>
            {editing === "new" ? "New plan" : `Change ${form.name || "plan"}`}
          </h2>
          <Field label="Plan name" value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} hint="Like Unlimited, 8 classes a month, or Family." />
          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">Visits</legend>
            <div className="choice-list">
              {PLAN_ACCESS.map((a) => (
                <label key={a.id} className="choice">
                  <input type="radio" name="plan-access" checked={form.access === a.id} onChange={() => set({ access: a.id })} />
                  <span>
                    <strong>{a.label}</strong>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {form.access === "visits" && (
            <Field label="Visits a month" type="number" inputMode="numeric" min={1} max={100} value={form.visitsPerMonth} onChange={(e) => set({ visitsPerMonth: e.target.value })} hint="For each person on the membership. Counted by calendar month." />
          )}
          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">Group classes</legend>
            <div className="choice-list">
              {PLAN_CLASSES.map((x) => (
                <label key={x.id} className="choice">
                  <input type="radio" name="plan-classes" checked={form.classes === x.id} onChange={() => set({ classes: x.id })} />
                  <span>
                    <strong>{x.label}</strong>
                    {x.id === "visit" && form.access === "unlimited" && <span className="hint">With unlimited visits, classes never run out.</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="field">
            <label htmlFor="plan-period">Billed</label>
            <select id="plan-period" value={form.period} onChange={(e) => set({ period: e.target.value as Form["period"] })}>
              {MEMBERSHIP_PERIODS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <Field label={`Price ${MEMBERSHIP_PERIODS.find((p) => p.id === form.period)!.per}`} inputMode="decimal" value={form.price} onChange={(e) => set({ price: e.target.value })} />

          <fieldset className="stack">
            <legend className="legend">Extras</legend>
            <label className="choice">
              <input type="checkbox" checked={form.signupOn} onChange={(e) => set({ signupOn: e.target.checked })} />
              <span>
                <strong>Sign-up fee</strong>
                <span className="hint">Charged once, when someone joins.</span>
              </span>
            </label>
            {form.signupOn && <Field label="Sign-up fee" inputMode="decimal" value={form.signupFee} onChange={(e) => set({ signupFee: e.target.value })} />}

            <label className="choice">
              <input type="checkbox" checked={form.termOn} onChange={(e) => set({ termOn: e.target.checked })} />
              <span>
                <strong>Minimum term</strong>
                <span className="hint">Members agree to stay a number of months. You can add a fee for cancelling sooner.</span>
              </span>
            </label>
            {form.termOn && (
              <>
                <Field label="Minimum months" type="number" inputMode="numeric" min={1} max={36} value={form.minTermMonths} onChange={(e) => set({ minTermMonths: e.target.value })} />
                <Field label="Early-cancel fee (optional)" inputMode="decimal" value={form.earlyFee} onChange={(e) => set({ earlyFee: e.target.value })} hint="Leave empty for none." />
              </>
            )}

            <label className="choice">
              <input type="checkbox" checked={form.discountOn} onChange={(e) => set({ discountOn: e.target.checked })} />
              <span>
                <strong>Member discount</strong>
                <span className="hint">A percent off services and products at checkout, taken off automatically while the membership is active.</span>
              </span>
            </label>
            {form.discountOn && (
              <Field label="Percent off" type="number" inputMode="numeric" min={1} max={100} value={form.discountPercent} onChange={(e) => set({ discountPercent: e.target.value })} />
            )}

            <label className="choice">
              <input type="checkbox" checked={form.taxable} onChange={(e) => set({ taxable: e.target.checked })} />
              <span>
                <strong>Charge sales tax</strong>
                <span className="hint">At your sales tax rate (Payments settings). Check whether your state taxes memberships.</span>
              </span>
            </label>
          </fieldset>

          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">Who it covers</legend>
            <div className="choice-list">
              {PLAN_FAMILY.map((x) => (
                <label key={x.id} className="choice">
                  <input type="radio" name="plan-family" checked={form.family === x.id} onChange={() => set({ family: x.id })} />
                  <span>
                    <strong>{x.label}</strong>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {form.family === "addon" && <Field label="Price for each extra person" inputMode="decimal" value={form.addon} onChange={(e) => set({ addon: e.target.value })} hint="Added to each bill. Each person gets their own check-in code." />}
          {form.family !== "none" && (
            <Field label="Most people, the payer included" type="number" inputMode="numeric" min={2} max={MAX_HOUSEHOLD} value={form.maxPeople} onChange={(e) => set({ maxPeople: e.target.value })} />
          )}

          <label className="choice">
            <input type="checkbox" checked={form.online} onChange={(e) => set({ online: e.target.checked })} />
            <span>
              <strong>Offer on the Join page</strong>
              <span className="hint">People can join online and pay by card, which is saved for their next payments. Needs your Stripe account connected.</span>
            </span>
          </label>

          {editing !== "new" && (
            <label className="choice">
              <input type="checkbox" checked={form.active} onChange={(e) => set({ active: e.target.checked })} />
              <span>
                <strong>Offer this plan</strong>
                <span className="hint">Turn off to stop signing people up. Current members stay on it.</span>
              </span>
            </label>
          )}

          {"body" in preview && (
            <div className="stack" style={{ gap: "0.25rem" }}>
              <strong>What members see</strong>
              <span>{describePlan(preview.body)}</span>
              <ul>
                {planTerms(preview.body).map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save plan"}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="stack" aria-labelledby="plan-list">
        <h2 id="plan-list">Plans</h2>
        {!plans ? (
          <p role="status">Loading…</p>
        ) : plans.length === 0 ? (
          <p className="muted">No plans yet.</p>
        ) : (
          <ul className="visit-list">
            {plans.map((p) => (
              <li key={p.id} className="card stack" style={{ gap: "0.25rem" }}>
                <strong>
                  {p.name}
                  {!p.active && " (not offered)"}
                </strong>
                <span>{p.summary}</span>
                <span className="hint">
                  {[
                    p.signupFeeCents ? `Sign-up fee ${formatCents(p.signupFeeCents)}` : "No sign-up fee",
                    p.minTermMonths ? `${p.minTermMonths}-month minimum` : "No contract",
                    p.discountPercent ? `${p.discountPercent}% member discount` : null,
                    p.taxable ? "Taxed" : null,
                    p.online ? "On the Join page" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <div>
                  <button
                    className="btn btn-secondary"
                    type="button"
                    onClick={() => {
                      setForm(fromPlan(p));
                      setEditing(p.id);
                    }}
                  >
                    Change<span className="visually-hidden"> {p.name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
