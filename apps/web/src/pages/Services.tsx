import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { formatCents, looksLikeBeauty, looksLikePatchTest, looksLikeLesson, looksLikeTraining, parseDollars, SERVICE_PLACES, SERVICE_PLACE_LABELS, type ServicePlace } from "@sas/core";
import { SERVICE_GROUPS, getSpecialty, suggestedServiceGroups, teamSpecialtyChoices, type ServiceGroup } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { scheduling, type Service } from "../lib/scheduling";

const CUSTOM = "custom";

export function Services() {
  const { business } = useCurrentBusiness();
  const [services, setServices] = useState<Service[] | null>(null);
  const [teamSpecialties, setTeamSpecialties] = useState<string[]>([]);
  const [pick, setPick] = useState(CUSTOM);
  const [name, setName] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [price, setPrice] = useState("");
  const [who, setWho] = useState("");
  /** Ticked by the name and who does it, until the owner chooses. */
  const [trainingPick, setTrainingPick] = useState<boolean | null>(null);
  const [lessonPick, setLessonPick] = useState<boolean | null>(null);
  const lessonsOn = !!business && !business.menuOff.includes("lessons");
  const isLesson = lessonPick ?? (lessonsOn && trainingPick !== true && looksLikeLesson(name, who));
  const [beautyPick, setBeautyPick] = useState<boolean | null>(null);
  const [patchPick, setPatchPick] = useState<boolean | null>(null);
  const [place, setPlace] = useState<ServicePlace>("client");
  /** Job addresses is on: each service says where it happens. */
  const placesOn = !!business && !business.menuOff.includes("job_addresses");
  const beautyOn = !!business && !business.menuOff.includes("beauty");
  const isBeauty = beautyPick ?? (beautyOn && !isLesson && trainingPick !== true && looksLikeBeauty(name, who));
  const needsPatch = isBeauty && (patchPick ?? looksLikePatchTest(name));
  const isTraining = trainingPick ?? (!isLesson && !isBeauty && looksLikeTraining(name, who));
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    scheduling
      .services(business.id)
      .then((r) => {
        setServices(r.services);
        setTeamSpecialties(r.teamSpecialties ?? []);
      })
      .catch(() => setServices([]));
  }, [business]);
  useEffect(load, [load]);

  const groups = useMemo(() => (business ? suggestedServiceGroups(business.templateId, teamSpecialties, business.kindId) : []), [business, teamSpecialties]);
  const have = useMemo(() => new Set((services ?? []).map((s) => s.name.trim().toLowerCase())), [services]);

  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");
  // Personal training forms (More, Modules): off, the box shows only for a service that is, or sounds like, training.
  const trainingOn = !business.menuOff.includes("training");

  function choose(value: string) {
    setPick(value);
    setMessage(null);
    if (value === CUSTOM) {
      setName("");
      setWho("");
      return;
    }
    const [groupId, index] = value.split(":");
    const group = SERVICE_GROUPS.find((g) => g.id === groupId);
    const svc = group?.services[Number(index)];
    if (!group || !svc) return;
    setName(svc.name);
    setMinutes(String(svc.duration));
    setWho(group.specialty ?? "");
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const durationMinutes = Number(minutes);
    const priceCents = price.trim() ? parseDollars(price) : 0;
    if (!name.trim() || !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 720 || priceCents === null) {
      return setMessage({ kind: "error", text: "Enter a name, a length from 5 to 720 minutes and a price (or leave the price empty)." });
    }
    if (have.has(name.trim().toLowerCase())) {
      return setMessage({ kind: "error", text: `You already have a service called ${name.trim()}. Change the name to add another.` });
    }
    try {
      await api(`/api/businesses/${business!.id}/services`, { body: { name: name.trim(), durationMinutes, priceCents, specialty: who || null, training: isTraining, lesson: isLesson, beauty: isBeauty, patchTest: needsPatch, ...(placesOn ? { place } : {}) } });
      setMessage({ kind: "success", text: `${name.trim()} was added.` });
      setPick(CUSTOM);
      setName("");
      setPrice("");
      setWho("");
      setTrainingPick(null);
      setLessonPick(null);
      setBeautyPick(null);
      setPatchPick(null);
      setPlace("client");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  const options = (g: ServiceGroup) => (
    <optgroup key={g.id} label={g.title}>
      {g.services.map((svc, i) => {
        const added = have.has(svc.name.toLowerCase());
        return (
          <option key={svc.name} value={`${g.id}:${i}`} disabled={added}>
            {svc.name} ({svc.duration} min){added ? " (already added)" : ""}
          </option>
        );
      })}
    </optgroup>
  );

  return (
    <div className="stack">
      <PageTitle sub="What clients can book, and how long each takes.">Services</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <ul className="visit-list">
        {(services ?? []).map((s) => (
          <li key={s.id} className="card stack">
            <div>
              <strong>{s.name}</strong>
              <p className="hint" style={{ margin: 0 }}>
                {s.durationMinutes} minutes · {s.priceCents ? formatCents(s.priceCents) : "no price set"}
                {s.taxable ? " · taxable" : ""}
                {s.training ? " · training forms" : ""}
                {lessonsOn && s.lesson ? " · lesson" : ""}
                {beautyOn && s.beauty ? ` · beauty form${s.patchTest ? " and patch test" : ""}` : ""}
                {placesOn && s.place && s.place !== "client" ? ` · ${SERVICE_PLACE_LABELS[s.place].toLowerCase()}` : ""}
                {s.specialty ? ` · ${getSpecialty(s.specialty)?.field ?? ""}` : ""}
              </p>
            </div>
            {canManage && (
              <div className="row">
                <ServicePrice businessId={business.id} trainingOn={trainingOn} lessonsOn={lessonsOn} beautyOn={beautyOn} placesOn={placesOn} service={s} teamSpecialties={teamSpecialties} onSaved={(text) => { setMessage({ kind: "success", text }); load(); }} />
                <RemoveService
                  businessId={business.id}
                  service={s}
                  onDone={(text, kind) => {
                    setMessage({ kind, text });
                    if (kind === "success") load();
                  }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-service-title">
          <h2 id="add-service-title">Add a service</h2>
          <div className="field">
            <label htmlFor="service-pick">Choose a service</label>
            <span id="service-pick-hint" className="hint">
              Usual services for your business and the people on your team, or make your own. You can change the name and length before adding it.
            </span>
            <select id="service-pick" aria-describedby="service-pick-hint" value={pick} onChange={(e) => choose(e.target.value)}>
              <option value={CUSTOM}>Make my own service</option>
              {groups.map((g) => options(g))}
            </select>
          </div>
          <Field
            label="Service name"
            hint={pick === CUSTOM ? "Any name you like, such as \"Signature massage\"." : undefined}
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
          <Field label="Length in minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
          <Field label="Price in dollars (optional)" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          <div className="field">
            <label htmlFor="service-who">Who does it</label>
            <span id="service-who-hint" className="hint">
              Online booking offers it only with people of this kind.
            </span>
            <select id="service-who" aria-describedby="service-who-hint" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Anyone on the team</option>
              {teamSpecialtyChoices(teamSpecialties, [who]).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
          </div>
          {(trainingOn || isTraining || trainingPick !== null) && <TrainingBox checked={isTraining} onChange={(v) => { setTrainingPick(v); if (v) { setLessonPick(false); setBeautyPick(false); } }} />}
          {lessonsOn && <LessonBox checked={isLesson} onChange={(v) => { setLessonPick(v); if (v) { setTrainingPick(false); setBeautyPick(false); } }} />}
          {beautyOn && <BeautyBoxes beauty={isBeauty} patchTest={needsPatch} onBeauty={(v) => { setBeautyPick(v); if (v) { setTrainingPick(false); setLessonPick(false); } }} onPatchTest={setPatchPick} />}
          {placesOn && <PlaceSelect id="new-place" value={place} onChange={setPlace} />}
          <button className="btn" type="submit">
            Add service
          </button>
        </form>
      )}
    </div>
  );
}

function PlaceSelect({ id, value, booked, onChange }: { id: string; value: ServicePlace; booked?: boolean; onChange: (v: ServicePlace) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>Where it happens</label>
      <span id={`${id}-hint`} className="hint">
        Only a service at the client's address asks for one when booking.{booked ? " Visits already booked stay as they are." : ""}
      </span>
      <select id={id} aria-describedby={`${id}-hint`} value={value} onChange={(e) => onChange(e.target.value as ServicePlace)}>
        {SERVICE_PLACES.map((p) => (
          <option key={p} value={p}>
            {SERVICE_PLACE_LABELS[p]}
          </option>
        ))}
      </select>
    </div>
  );
}

function TrainingBox({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="choice">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        This is personal training
        <span className="hint">Its visits get the personal training intake form, a consent worded for training and the trainer's visit form, instead of the health history, massage consent and SOAP note.</span>
      </span>
    </label>
  );
}

function LessonBox({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="choice">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        This is a lesson
        <span className="hint">Its visits get attendance, a note with what to practice, and make-up lessons.</span>
      </span>
    </label>
  );
}

function BeautyBoxes({ beauty, patchTest, onBeauty, onPatchTest }: { beauty: boolean; patchTest: boolean; onBeauty: (v: boolean) => void; onPatchTest: (v: boolean) => void }) {
  return (
    <>
      <label className="choice">
        <input type="checkbox" checked={beauty} onChange={(e) => onBeauty(e.target.checked)} />
        <span>
          This is a lash, brow, waxing or tanning service
          <span className="hint">Clients fill in the beauty form and sign its consent, once a year.</span>
        </span>
      </label>
      {beauty && (
        <label className="choice">
          <input type="checkbox" checked={patchTest} onChange={(e) => onPatchTest(e.target.checked)} />
          <span>
            It needs a patch test first
            <span className="hint">You're warned when it's missing or old. You can still book and do the service.</span>
          </span>
        </label>
      )}
    </>
  );
}

function ServicePrice({ businessId, trainingOn, lessonsOn, beautyOn, placesOn, service, teamSpecialties, onSaved }: { businessId: string; trainingOn: boolean; lessonsOn: boolean; beautyOn: boolean; placesOn: boolean; service: Service; teamSpecialties: string[]; onSaved: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState((service.priceCents / 100).toFixed(2));
  const [taxable, setTaxable] = useState(service.taxable);
  const [specialty, setSpecialty] = useState(service.specialty ?? "");
  const [training, setTraining] = useState(!!service.training);
  const [lesson, setLesson] = useState(!!service.lesson);
  const [beauty, setBeauty] = useState(!!service.beauty);
  const [patchTest, setPatchTest] = useState(!!service.patchTest);
  const [place, setPlace] = useState<ServicePlace>(service.place ?? "client");
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button className="btn btn-secondary" onClick={() => setOpen(true)}>
        Change price, {placesOn ? "place, " : ""}who does it or forms<span className="visually-hidden"> for {service.name}</span>
      </button>
    );
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const priceCents = parseDollars(price);
    if (priceCents === null) return setError("Enter a price, like 90 or 90.00.");
    try {
      await api(`/api/businesses/${businessId}/services/${service.id}`, {
        method: "PUT",
        body: { name: service.name, durationMinutes: service.durationMinutes, priceCents, taxable, specialty: specialty || null, training, lesson, beauty, patchTest: beauty && patchTest, ...(placesOn ? { place } : {}) },
      });
      setOpen(false);
      const moved = placesOn && place !== (service.place ?? "client");
      const priced = priceCents !== service.priceCents;
      onSaved(moved ? `${service.name} is now ${SERVICE_PLACE_LABELS[place].toLowerCase()}${priced ? ` and costs ${formatCents(priceCents)}` : ""}. Visits already booked stay as they are.` : `${service.name} now costs ${formatCents(priceCents)}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate style={{ flexBasis: "100%" }}>
      <Field label={`Price of ${service.name} in dollars`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} error={error ?? undefined} />
      <label className="choice">
        <input type="checkbox" checked={taxable} onChange={(e) => setTaxable(e.target.checked)} />
        <span>Charge sales tax on this service</span>
      </label>
      {(trainingOn || service.training || training || looksLikeTraining(service.name, specialty)) && <TrainingBox checked={training} onChange={(v) => { setTraining(v); if (v) { setLesson(false); setBeauty(false); } }} />}
      {lessonsOn && <LessonBox checked={lesson} onChange={(v) => { setLesson(v); if (v) { setTraining(false); setBeauty(false); } }} />}
      {beautyOn && <BeautyBoxes beauty={beauty} patchTest={patchTest} onBeauty={(v) => { setBeauty(v); if (v) { setTraining(false); setLesson(false); } }} onPatchTest={setPatchTest} />}
      <div className="field">
        <label htmlFor={`who-${service.id}`}>Who does it</label>
        <span id={`who-${service.id}-hint`} className="hint">
          Online booking offers it only with people of this kind.
        </span>
        <select id={`who-${service.id}`} aria-describedby={`who-${service.id}-hint`} value={specialty} onChange={(e) => setSpecialty(e.target.value)}>
          <option value="">Anyone on the team</option>
          {teamSpecialtyChoices(teamSpecialties, [service.specialty]).map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
      </div>
      {placesOn && <PlaceSelect id={`place-${service.id}`} value={place} booked onChange={setPlace} />}
      <div className="row">
        <button className="btn" type="submit">
          Save
        </button>
        <button className="btn btn-secondary" type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Removes a service after a confirm step. It's kept behind the scenes, so visits, sales and
 * invoices that used it keep its name; it just can't be booked or sold anymore.
 */
function RemoveService({ businessId, service, onDone }: { businessId: string; service: Service; onDone: (text: string, kind: "success" | "error") => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!confirming) {
    return (
      <button className="btn btn-danger" type="button" aria-label={`Remove ${service.name}`} onClick={() => setConfirming(true)}>
        Remove
      </button>
    );
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/api/businesses/${businessId}/services/${service.id}`, { method: "DELETE" });
      onDone(`${service.name} was removed.`, "success");
    } catch (err) {
      onDone(err instanceof ApiError ? err.message : `Couldn't remove ${service.name}.`, "error");
      setBusy(false);
      setConfirming(false);
    }
  }
  return (
    <div className="stack" role="group" aria-label={`Remove ${service.name}?`} style={{ flexBasis: "100%" }}>
      <p style={{ margin: 0 }}>
        <strong>Remove {service.name}?</strong> It won't be offered for new bookings, online booking or checkout. Visits already booked and past sales keep it.
      </p>
      <div className="row">
        <button className="btn btn-danger" type="button" onClick={remove} disabled={busy}>
          {busy ? "Removing…" : "Yes, remove it"}
        </button>
        <button className="btn btn-secondary" type="button" onClick={() => setConfirming(false)} autoFocus>
          Keep it
        </button>
      </div>
    </div>
  );
}
