import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { addressProblem, sameAddress, describeSchedule, getSpecialty, validateSchedule, type Recurrence, type VisitEmailResult, type Weekday } from "@sas/core";
import { Alert } from "../components/Alert";
import { BookAnyway } from "../components/BookAnyway";
import { ConflictAlert } from "../components/ConflictAlert";
import { Field } from "../components/Field";
import { TextArea } from "../components/TextArea";
import { addresses, type JobAddress } from "../lib/addresses";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { DAY_NAMES, timeToMinute, todayIn, weekdayIndex } from "../lib/dates";
import { estimates, type Estimate } from "../lib/estimates";
import { family } from "../lib/lessons";
import { scheduling, type Client, type ConflictInfo, type Service, type SkipPlan, type StaffMember, rooms as roomsApi, type Room } from "../lib/scheduling";
import { useSession } from "../lib/session";

type RepeatChoice = "none" | "weekly" | "monthlyDate" | "monthlyWeekday" | "daily";
type EndChoice = "never" | "until" | "count";

const ORDINAL = ["first", "second", "third", "fourth", "last"];

/** Builds the repeat rule from the form's choices. */
export function buildRecurrence(
  choice: RepeatChoice,
  weeks: number,
  weekdays: Weekday[],
  months: number,
  end: EndChoice,
  until: string,
  count: number,
): Recurrence | null {
  const endRule: Recurrence["end"] = end === "never" ? { type: "never" } : end === "until" ? { type: "until", date: until } : { type: "count", count };
  switch (choice) {
    case "none":
      return null;
    case "daily":
      return { freq: "daily", interval: 1, end: endRule };
    case "weekly":
      return { freq: "weekly", interval: weeks, weekdays, end: endRule };
    case "monthlyDate":
      return { freq: "monthly", interval: months, monthlyBy: "dayOfMonth", end: endRule };
    case "monthlyWeekday":
      return { freq: "monthly", interval: months, monthlyBy: "weekdayOfMonth", end: endRule };
  }
}

export function NewAppointment() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [clients, setClients] = useState<Client[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomId, setRoomId] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [clientId, setClientId] = useState("");
  const [newClient, setNewClient] = useState(false);
  const [newClientName, setNewClientName] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [newClientEmail, setNewClientEmail] = useState("");
  // Lessons: a parent books for their child, who gets their own page (owner, 2026-12-24).
  const [newStudent, setNewStudent] = useState("");
  /** The approved estimate this job is booked from (owner, 2026-12-24). */
  const estimate = useRef<Estimate | null>(null);
  const lessonsOn = !!business && !business.menuOff.includes("lessons");
  // Where the job is (owner, 2026-12-24): their main address, another one, or a new one typed here.
  const addressesOn = !!business && !business.menuOff.includes("job_addresses");
  const [places, setPlaces] = useState<JobAddress[]>([]);
  const [placeId, setPlaceId] = useState<string>("");
  const [newPlace, setNewPlace] = useState("");
  // The client's confirmation email (owner, 2026-12-21: "make sure it never happens again"): on unless unchecked.
  const [emailClient, setEmailClient] = useState(true);
  const [serviceId, setServiceId] = useState("");
  const [staffId, setStaffId] = useState("");
  const [date, setDate] = useState(params.get("date") ?? "");
  const [time, setTime] = useState(() => (/^\d{2}:\d{2}$/.test(params.get("time") ?? "") ? params.get("time")! : "10:00"));
  const [duration, setDuration] = useState(60);
  const [repeat, setRepeat] = useState<RepeatChoice>("none");
  const [weeks, setWeeks] = useState(1);
  const [months, setMonths] = useState(1);
  const [weekdays, setWeekdays] = useState<Weekday[]>([]);
  const [end, setEnd] = useState<EndChoice>("never");
  const [until, setUntil] = useState("");
  const [count, setCount] = useState(10);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  /** The client owes a no-show or late-cancel charge: paid or waived on their page before booking. */
  const [feeOwed, setFeeOwed] = useState<{ message: string; clientId: string } | null>(null);
  /** Staff chose to book anyway (for example a medical reason); the charge stays owed. */
  const unpaidOk = useRef(false);
  const [conflict, setConflict] = useState<{ message: string; conflicts: ConflictInfo[]; skip: SkipPlan | null } | null>(null);
  // What the last try already agreed to (book outside hours, skip dates), so the next answer keeps it.
  const [allowedOutside, setAllowedOutside] = useState(false);
  const [pendingSkips, setPendingSkips] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [availability, setAvailability] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    if (!date) setDate(todayIn(business.timezone));
    const from = params.get("estimate");
    Promise.all([scheduling.clients(business.id), scheduling.services(business.id), scheduling.staff(business.id), roomsApi.list(business.id).catch(() => ({ rooms: [] as Room[] })), from ? estimates.get(business.id, from) : null])
      .then(([c, s, st, r, est]) => {
        estimate.current = est;
        setRooms(r.rooms.filter((x) => x.active));
        setClients(c.clients);
        setServices(s.services);
        setStaff(st.staff);
        // Booking someone's next visit (from a receipt or the bring-back list) starts filled in.
        const want = { client: params.get("client"), service: params.get("service"), staff: params.get("staff") };
        if (want.client && c.clients.some((x) => x.id === want.client)) setClientId(want.client);
        const svc = s.services.find((x) => x.id === want.service);
        if (svc) {
          setServiceId(svc.id);
          setDuration(svc.durationMinutes);
        }
        const who = st.staff.find((x) => x.id === want.staff)?.id;
        setStaffId((cur) => cur || who || st.staff.find((x) => x.id === me?.user.id)?.id || st.staff[0]?.id || "");
        if (c.clients.length === 0) setNewClient(true);
        setLoaded(true);
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Could not load the form."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id]);

  useEffect(() => {
    setPlaces([]);
    setPlaceId("");
    if (!business || !addressesOn || !clientId || newClient) return;
    let live = true;
    addresses
      .list(business.id, clientId)
      .then((l) => {
        if (!live) return;
        setPlaces(l);
        // Booked from an estimate: where that work is done, one of theirs or a new one.
        const work = estimate.current?.clientId === clientId ? estimate.current.workAddress : "";
        const known = work ? l.find((a) => sameAddress(a.address, work)) : l.find((a) => a.main);
        setPlaceId(known?.id ?? (work && l.length ? "new" : ""));
        if (work && !known) setNewPlace(work);
      })
      .catch(() => live && setError("Their addresses didn't load. You can add one on the visit after booking."));
    return () => {
      live = false;
    };
  }, [business?.id, addressesOn, clientId, newClient]);

  // When repeating weekly, start with the chosen date's weekday.
  useEffect(() => {
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) setWeekdays([weekdayIndex(date) as Weekday]);
  }, [date]);

  const chosenService = services.find((s) => s.id === serviceId);
  // At your place, or by phone or video: no address (one can be added on the visit).
  const asksPlace = addressesOn && (chosenService?.place ?? "client") === "client";
  // Rooms this visit can use: none to choose when the business has no rooms or the service needs none.
  const roomChoices =
    rooms.length === 0 || chosenService?.usesRoom === false ? null : rooms.filter((r) => !chosenService?.roomIds?.length || chosenService.roomIds.includes(r.id));

  const startMinute = timeToMinute(time);
  const recurrence = buildRecurrence(repeat, weeks, weekdays, months, end, until, count);
  const schedule = useMemo(
    () => (startMinute === null || !date ? null : { startDate: date, startMinute, durationMinutes: duration, recurrence }),
    [date, startMinute, duration, recurrence],
  );
  let summary = "";
  if (schedule && !validateSchedule(schedule)) summary = describeSchedule(schedule);

  if (loadError) return <Alert kind="error">{loadError}</Alert>;
  if (!business || !loaded) return <p role="status">Loading…</p>;

  const dayOfMonth = date ? Number(date.slice(8, 10)) : 1;
  const nth = ORDINAL[Math.min(Math.ceil(dayOfMonth / 7), 5) - 1];
  const dayName = date ? DAY_NAMES[weekdayIndex(date)] : "";

  async function submit(e: FormEvent | null, allowOutsideHours = false, skipDates: string[] = []) {
    e?.preventDefault();
    // A fresh press of Book starts over; the skip and "book anyway" buttons build on the last try.
    if (e?.type === "submit") {
      allowOutsideHours = false;
      skipDates = [];
      unpaidOk.current = false;
    }
    setAllowedOutside(allowOutsideHours);
    setPendingSkips(skipDates);
    setError(null);
    setFeeOwed(null);
    setConflict(null);
    setAvailability(null);
    const next: Record<string, string> = {};
    if (newClient ? !newClientName.trim() : !clientId) next.client = newClient ? "Enter the client's name." : "Choose a client.";
    if (!staffId) next.staff = "Choose who the appointment is with.";
    const problem = schedule ? validateSchedule(schedule) : "Choose a date and time.";
    if (problem) next.schedule = problem;
    // "New address" chosen, or none on file and something typed.
    const typing = asksPlace && (placeId === "new" || (!placeId && !places.length));
    if (typing && (placeId === "new" || newPlace.trim())) {
      const wrong = addressProblem(newPlace);
      if (wrong) next.address = wrong;
    }
    setErrors(next);
    if (Object.keys(next).length) {
      setError("Please fix the highlighted fields.");
      return;
    }
    setBusy(true);
    try {
      let cid = clientId;
      if (newClient) {
        // The new client belongs to the provider being booked (the front desk never owns clients).
        const created = await api<{ id: string }>(`/api/businesses/${business!.id}/clients`, { body: { name: newClientName, phone: newClientPhone, email: newClientEmail.trim(), providerId: staffId } });
        cid = created.id;
        setClients((cs) => [...cs, { id: cid, name: newClientName, phone: newClientPhone, email: newClientEmail.trim() }]);
        setClientId(cid);
        setNewClient(false);
        if (lessonsOn && newStudent.trim()) {
          try {
            const student = await family.addStudent(business!.id, cid, { name: newStudent.trim() });
            cid = student.id;
            setClients((cs) => [...cs, { id: cid, name: newStudent.trim(), phone: newClientPhone, email: newClientEmail.trim(), parentName: newClientName }]);
            setClientId(cid);
            setNewStudent("");
          } catch {
            return setError(`${newClientName} was added, but ${newStudent.trim()} wasn't, so nothing is booked. Add the student on ${newClientName}'s page, then book again.`);
          }
        }
      }
      let addressId: string | null = placeId && placeId !== "new" ? placeId : null;
      if (typing && newPlace.trim()) {
        const added = await addresses.add(business!.id, cid, { label: places.length ? "Job address" : "Home", address: newPlace });
        addressId = added.id;
        setPlaces(added.addresses);
        setPlaceId(added.id);
        setNewPlace("");
      }
      const r = await api<{ id: string; skippedDates?: string[]; clientEmail?: VisitEmailResult }>(`/api/businesses/${business!.id}/appointments`, {
        body: {
          staffUserId: staffId, clientId: cid, serviceId: serviceId || null, date, startMinute, durationMinutes: duration, recurrence, allowOutsideHours, roomId: roomId || null, emailClient, ...(asksPlace ? { addressId } : {}),
          ...(skipDates.length ? { skipDates } : {}),
          ...(unpaidOk.current ? { allowUnpaidFee: true } : {}),
        },
      });
      // The visit is booked either way; the estimate just may not show it.
      if (estimate.current?.clientId === cid) await estimates.booked(business!.id, estimate.current.id, r.id).catch(() => undefined);
      const skipped = r.skippedDates ?? [];
      // A skipped first date: open the calendar on the first date that was booked.
      navigate(`/schedule?date=${date}&saved=1`, { state: { ...(skipped.length ? { skipped } : {}), ...(r.clientEmail ? { clientEmail: r.clientEmail } : {}) } });
    } catch (err) {
      if (err instanceof ApiError && (err.code === "outside_hours" || err.code === "time_off" || err.code === "busy_personal")) {
        setAvailability(err.message);
      } else if (err instanceof ApiError && err.code === "fee_owed") {
        setFeeOwed({ message: err.message, clientId });
      } else if (err instanceof ApiError && err.code === "conflict") {
        setConflict({ message: err.message, conflicts: (err.data.conflicts as ConflictInfo[]) ?? [], skip: (err.data.skip as SkipPlan | undefined) ?? null });
      } else setError(err instanceof ApiError ? err.message : "Could not save the appointment.");
    } finally {
      setBusy(false);
    }
  }

  // Services of the chosen person's specialty (and shared ones); everything for someone without one.
  const staffSpecialty = staff.find((x) => x.id === staffId)?.specialty ?? null;
  return (
    <div className="stack" style={{ maxWidth: "40rem" }}>
      <PageTitle>New appointment</PageTitle>
      <form className="stack" onSubmit={submit} noValidate>
        {error && <Alert kind="error">{error}</Alert>}
        {feeOwed && (
          <Alert kind="error">
            <div className="stack">
              <p style={{ margin: 0 }}>
                {feeOwed.message} <Link to={`/clients/${feeOwed.clientId}`}>Open their page</Link>
              </p>
              <p style={{ margin: 0 }}>For a medical or other forgivable reason, you can book anyway. The charge stays owed until you charge or waive it.</p>
              <button
                className="btn btn-secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  unpaidOk.current = true;
                  void submit(null, allowedOutside, pendingSkips);
                }}
              >
                Book anyway
              </button>
            </div>
          </Alert>
        )}
        {conflict && <ConflictAlert message={conflict.message} conflicts={conflict.conflicts} skip={conflict.skip} busy={busy} onSkip={(dates) => submit(null, allowedOutside, dates)} />}
        {availability && <BookAnyway message={availability} onConfirm={(e) => submit(e, true, pendingSkips)} />}

        <fieldset className="card stack">
          <legend className="legend">Who</legend>
          {!newClient ? (
            <div className="field">
              <label htmlFor="client">Client</label>
              <select id="client" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-invalid={errors.client ? true : undefined} aria-describedby={errors.client ? "client-error" : undefined}>
                <option value="">Choose a client…</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.parentName ? ` (parent: ${c.parentName})` : ""}
                  </option>
                ))}
              </select>
              {errors.client && <span id="client-error" className="error-text">{errors.client}</span>}
            </div>
          ) : (
            <>
              <Field label="New client's name" value={newClientName} onChange={(e) => setNewClientName(e.target.value)} error={errors.client} autoComplete="off" />
              <Field label="Phone (optional)" type="tel" value={newClientPhone} onChange={(e) => setNewClientPhone(e.target.value)} autoComplete="off" />
              <Field label="Email (optional)" type="email" inputMode="email" value={newClientEmail} onChange={(e) => setNewClientEmail(e.target.value)} autoComplete="off" />
              {lessonsOn && <Field label="Student's name (optional)" hint="If the lesson is for their child. The client above is the parent, who gets the emails." value={newStudent} maxLength={120} onChange={(e) => setNewStudent(e.target.value)} autoComplete="off" />}
            </>
          )}
          {clients.length > 0 && (
            <button type="button" className="btn btn-secondary" onClick={() => setNewClient(!newClient)}>
              {newClient ? "Choose an existing client" : "Add a new client"}
            </button>
          )}
          <div className="field">
            <label htmlFor="staff">With</label>
            <select
              id="staff"
              value={staffId}
              onChange={(e) => {
                setStaffId(e.target.value);
                // Keep the service only if this person does it.
                const who = staff.find((x) => x.id === e.target.value);
                const svc = services.find((x) => x.id === serviceId);
                if (svc?.specialty && who?.specialty && svc.specialty !== who.specialty) setServiceId("");
              }}
              aria-invalid={errors.staff ? true : undefined}
            >
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {getSpecialty(s.specialty)?.title && staff.some((x) => x.specialty !== s.specialty) ? ` (${getSpecialty(s.specialty)!.title})` : ""}
                </option>
              ))}
            </select>
            {errors.staff && <span className="error-text">{errors.staff}</span>}
          </div>
          <div className="field">
            <label htmlFor="service">Service</label>
            <select
              id="service"
              value={serviceId}
              onChange={(e) => {
                setServiceId(e.target.value);
                const svc = services.find((s) => s.id === e.target.value);
                if (svc) setDuration(svc.durationMinutes);
                setRoomId(""); // the rooms on offer depend on the service
              }}
            >
              <option value="">No service</option>
              {services.filter((s) => !s.specialty || !staffSpecialty || s.specialty === staffSpecialty).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          {roomChoices && (
            <div className="field">
              <label htmlFor="room">Room</label>
              <select id="room" value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-describedby="room-hint">
                <option value="">Any free room</option>
                {roomChoices.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              <span id="room-hint" className="hint">
                {repeat === "none" ? "Any free room picks the first one free at that time." : "The same room for every visit; Any free room picks one free every time."}
              </span>
            </div>
          )}
          {addressesOn && !asksPlace && <p className="hint">{chosenService?.place === "remote" ? "This service is by phone or video." : "This service is at your place."} No address is needed.</p>}
          {rooms.length > 0 && chosenService?.usesRoom === false && <p className="hint">This service doesn&rsquo;t use a room.</p>}
        </fieldset>

        {asksPlace && (clientId || newClient) && (
          <fieldset className="card stack">
            <legend className="legend">Where</legend>
            {places.length > 0 && (
              <div className="field">
                <label htmlFor="place">Job address</label>
                <select id="place" value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
                  {places.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}: {a.address.replace(/\s+/g, " ")}
                    </option>
                  ))}
                  <option value="new">Type a new address</option>
                  <option value="">No address</option>
                </select>
              </div>
            )}
            {(placeId === "new" || !places.length) && (
              <TextArea
                label={places.length ? "New address" : "Job address (optional)"}
                hint="Street, city, state and ZIP code. Saved on the client's page, where you can name it and add access notes."
                rows={2}
                value={newPlace}
                onChange={(e) => setNewPlace(e.target.value)}
                error={errors.address}
                autoComplete="off"
              />
            )}
          </fieldset>
        )}

        <fieldset className="card stack">
          <legend className="legend">When</legend>
          <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <Field label="Start time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
          <div className="field">
            <label htmlFor="duration">Length</label>
            <select id="duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {[15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240].map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} hour${m >= 120 ? "s" : ""}${m % 60 ? ` ${m % 60} minutes` : ""}`}
                </option>
              ))}
            </select>
          </div>
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">Repeat</legend>
          <div className="field">
            <label htmlFor="repeat">Repeats</label>
            <select id="repeat" value={repeat} onChange={(e) => setRepeat(e.target.value as RepeatChoice)}>
              <option value="none">Does not repeat</option>
              <option value="weekly">Weekly or every few weeks</option>
              <option value="monthlyDate">Monthly on day {dayOfMonth}</option>
              <option value="monthlyWeekday">
                Monthly on the {nth} {dayName}
              </option>
              <option value="daily">Every day</option>
            </select>
          </div>

          {repeat === "weekly" && (
            <>
              <div className="field">
                <label htmlFor="weeks">How often</label>
                <select id="weeks" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? "Every week" : `Every ${n} weeks`}
                    </option>
                  ))}
                </select>
              </div>
              <fieldset>
                <legend className="legend">On these days</legend>
                <div className="choice-list" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(9rem, 1fr))" }}>
                  {DAY_NAMES.map((name, i) => (
                    <label key={name} className="choice">
                      <input
                        type="checkbox"
                        checked={weekdays.includes(i as Weekday)}
                        onChange={(e) => setWeekdays(e.target.checked ? [...weekdays, i as Weekday] : weekdays.filter((d) => d !== i))}
                      />
                      <span>{name}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}

          {(repeat === "monthlyDate" || repeat === "monthlyWeekday") && (
            <div className="field">
              <label htmlFor="months">How often</label>
              <select id="months" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                {[1, 2, 3, 4, 6, 12].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "Every month" : n === 12 ? "Every year" : `Every ${n} months`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {repeat !== "none" && (
            <fieldset className="stack">
              <legend className="legend">Ends</legend>
              <label className="choice">
                <input type="radio" name="end" checked={end === "never"} onChange={() => setEnd("never")} />
                <span>
                  <strong>Never</strong>
                  <span className="hint">Keeps repeating forever until you stop it.</span>
                </span>
              </label>
              <label className="choice">
                <input type="radio" name="end" checked={end === "until"} onChange={() => setEnd("until")} />
                <span>
                  <strong>On a date</strong>
                </span>
              </label>
              {end === "until" && <Field label="Last date" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}
              <label className="choice">
                <input type="radio" name="end" checked={end === "count"} onChange={() => setEnd("count")} />
                <span>
                  <strong>After a number of visits</strong>
                </span>
              </label>
              {end === "count" && <Field label="Number of visits" type="number" min={1} max={5000} value={count} onChange={(e) => setCount(Number(e.target.value))} />}
            </fieldset>
          )}

          {errors.schedule && <p className="error-text">{errors.schedule}</p>}
          <p className="summary" aria-live="polite">
            {summary && (
              <>
                <span className="muted">Summary: </span>
                <strong>{summary}</strong>
              </>
            )}
          </p>
        </fieldset>

        <label className="choice">
          <input type="checkbox" checked={emailClient} onChange={(e) => setEmailClient(e.target.checked)} />
          <span>
            Email the client a confirmation
            <span className="hint">The day and time, a link to change or cancel, and an Add to calendar file, sent to the email address on their page.</span>
          </span>
        </label>
        <div className="row">
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Checking every date…" : "Book appointment"}
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => navigate(-1)}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
