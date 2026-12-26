import { useEffect, useState } from "react";
import { getSpecialty } from "@sas/core";
import { lengthChoices, scheduling, type Service, type StaffMember, type Visit } from "../lib/scheduling";
import { Alert } from "./Alert";

export interface VisitDetails {
  staffUserId: string;
  serviceId: string | null;
  durationMinutes: number;
}

export const detailsOf = (v: Visit): VisitDetails => ({ staffUserId: v.staffUserId, serviceId: v.serviceId, durationMinutes: v.durationMinutes });

/** Who a visit is with, its service and its length, when moving or changing it (owner, 2026-12-25). */
export function VisitServiceFields({ businessId, visit, value, onChange }: { businessId: string; visit: Visit; value: VisitDetails; onChange: (v: VisitDetails) => void }) {
  const [lists, setLists] = useState<{ services: Service[]; staff: StaffMember[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([scheduling.services(businessId), scheduling.staff(businessId)])
      .then(([s, st]) => live && setLists({ services: s.services, staff: st.staff }))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [businessId]);

  if (failed) return <Alert kind="error">The services didn&rsquo;t load, so only the date and time can be changed now. Close this and try again to change the service.</Alert>;
  if (!lists) return <p role="status">Loading services…</p>;

  const id = (name: string) => `${name}-${visit.appointmentId}`;
  const specialtyOf = (staffId: string) => lists.staff.find((x) => x.id === staffId)?.specialty ?? null;
  const fits = (s: Service, staffId: string) => !s.specialty || !specialtyOf(staffId) || s.specialty === specialtyOf(staffId);
  const services = lists.services.filter((s) => fits(s, value.staffUserId) || s.id === value.serviceId);
  // A service taken off the list since, or someone who has left, still shows on the visit it was booked for.
  const goneService = value.serviceId !== null && !services.some((s) => s.id === value.serviceId);
  const goneStaff = !lists.staff.some((s) => s.id === value.staffUserId);

  return (
    <>
      {(lists.staff.length > 1 || goneStaff) && (
        <div className="field">
          <label htmlFor={id("with")}>With</label>
          <select
            id={id("with")}
            value={value.staffUserId}
            onChange={(e) => {
              const svc = lists.services.find((s) => s.id === value.serviceId);
              // Keep the service only if this person does it.
              onChange({ ...value, staffUserId: e.target.value, serviceId: svc && !fits(svc, e.target.value) ? null : value.serviceId });
            }}
          >
            {goneStaff && <option value={value.staffUserId}>Same as now</option>}
            {lists.staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {getSpecialty(s.specialty)?.title && lists.staff.some((x) => x.specialty !== s.specialty) ? ` (${getSpecialty(s.specialty)!.title})` : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor={id("service")}>Service</label>
        <select
          id={id("service")}
          value={value.serviceId ?? ""}
          onChange={(e) => {
            const svc = lists.services.find((s) => s.id === e.target.value);
            onChange({ ...value, serviceId: e.target.value || null, durationMinutes: svc?.durationMinutes ?? value.durationMinutes });
          }}
        >
          <option value="">No service</option>
          {goneService && <option value={value.serviceId!}>{visit.serviceName ?? "Same as now"}</option>}
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={id("length")}>Length</label>
        <select id={id("length")} value={value.durationMinutes} onChange={(e) => onChange({ ...value, durationMinutes: Number(e.target.value) })}>
          {lengthChoices(visit.durationMinutes, value.durationMinutes).map((m) => (
            <option key={m} value={m}>
              {m} minutes
            </option>
          ))}
        </select>
      </div>
    </>
  );
}
