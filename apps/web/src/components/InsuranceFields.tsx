import { useId, type ReactNode } from "react";
import type { ClaimPerson } from "@sas/core";
import { Field } from "./Field";

export function Select({ label, hint, value, onChange, children }: { label: string; hint?: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && <span id={`${id}-hint`} className="hint">{hint}</span>}
      <select id={id} aria-describedby={hint ? `${id}-hint` : undefined} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </div>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="choice">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** City, state and ZIP. */
export function Place<T extends { city: string; state: string; zip: string }>({ v, set }: { v: T; set: (p: Partial<T>) => void }) {
  return (
    <>
      <Field label="City" autoComplete="off" maxLength={40} value={v.city} onChange={(e) => set({ city: e.target.value } as Partial<T>)} />
      <Field label="State (2 letters)" autoComplete="off" maxLength={2} value={v.state} onChange={(e) => set({ state: e.target.value.toUpperCase() } as Partial<T>)} />
      <Field label="ZIP" autoComplete="off" inputMode="numeric" maxLength={10} value={v.zip} onChange={(e) => set({ zip: e.target.value } as Partial<T>)} />
    </>
  );
}

/** A person as the insurance company has them. */
export function PersonFields({ p, set }: { p: ClaimPerson; set: (v: Partial<ClaimPerson>) => void }) {
  return (
    <>
      <Field label="Last name" autoComplete="off" maxLength={40} value={p.lastName} onChange={(e) => set({ lastName: e.target.value })} />
      <Field label="First name" autoComplete="off" maxLength={40} value={p.firstName} onChange={(e) => set({ firstName: e.target.value })} />
      <Field label="Middle initial (optional)" autoComplete="off" maxLength={20} value={p.middle} onChange={(e) => set({ middle: e.target.value })} />
      <Field label="Date of birth" type="date" value={p.dob} onChange={(e) => set({ dob: e.target.value })} />
      <Select label="Sex on the insurance" hint="The claim form only has M and F. Use what the insurance company has." value={p.sex} onChange={(v) => set({ sex: v as ClaimPerson["sex"] })}>
        <option value="">Choose</option>
        <option value="F">F</option>
        <option value="M">M</option>
      </Select>
      <Field label="Street address" autoComplete="off" maxLength={80} value={p.address} onChange={(e) => set({ address: e.target.value })} />
      <Place v={p} set={set} />
      <Field label="Phone (optional)" type="tel" autoComplete="off" maxLength={30} value={p.phone} onChange={(e) => set({ phone: e.target.value })} />
    </>
  );
}
