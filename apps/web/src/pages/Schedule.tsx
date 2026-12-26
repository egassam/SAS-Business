import { AgreementPrompt } from "../components/AgreementPrompt";
import { training } from "../lib/training";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { PATCH_TEST_WARNINGS, attendanceText, formatCents, formatMinute, visitEmailNote, zonedToUtc, type VisitEmailResult, type Weekday } from "@sas/core";
import { Alert } from "../components/Alert";
import { VisitAddress } from "../components/VisitAddress";
import { VisitServiceFields, detailsOf } from "../components/VisitServiceFields";
import { ConflictAlert } from "../components/ConflictAlert";
import { Field } from "../components/Field";
import { ClientVisitSearch } from "../components/ClientVisitSearch";
import { PageTitle } from "../components/PageTitle";
import { LessonMark } from "../components/LessonMark";
import { makeupText } from "../components/MakeupLesson";
import { ViewAsClient } from "../components/ViewAsClient";
import { lessons } from "../lib/lessons";
import { VideoWaiting } from "../components/VideoWaiting";
import { fitness } from "../lib/workouts";
import { useSession } from "../lib/session";
import { QuickLinks } from "../components/QuickLinks";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { DAY_NAMES, addDays, longDate, minuteToTime, shortDate, startOfWeek, timeToMinute, todayIn, weekdayIndex } from "../lib/dates";
import { rooms as roomsApi, scheduling, type ConflictInfo, type Room, type SkipPlan, type BusyTime, type StaffMember, type Visit, skippedSummary } from "../lib/scheduling";
import { fees, pos, type PosSettings } from "../lib/pos";
import { mayUseEmergency } from "../lib/emergency";

type View = "day" | "week" | "month";
type Action = "cancel" | "move" | "stop" | "repeat" | "change" | "noshow" | null;

const HOUR_REM = 3; // height of one hour in the day and week grids (rem, so it grows with text size)
const MIN_EVENT_MINUTES = 30; // short visits are drawn at least this tall, and laid out so they never overlap
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const dayNumber = (d: string) => Number(d.slice(8, 10));
const monthName = (d: string) => MONTHS[Number(d.slice(5, 7)) - 1]!;
const hourLabel = (h: number) => (h === 0 || h === 24 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`);

/** A stable color for each service, so the same kind of visit always looks the same. */
function colorFor(v: Visit): number {
  const key = v.serviceId ?? v.serviceName ?? String(v.durationMinutes);
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 6;
}

/** Places overlapping visits side by side: each gets a lane and the number of lanes in its group. */
function layout(list: Visit[]): Array<{ v: Visit; lane: number; lanes: number }> {
  const sorted = [...list].sort((a, b) => a.startMinute - b.startMinute || b.durationMinutes - a.durationMinutes);
  const out: Array<{ v: Visit; lane: number; lanes: number }> = [];
  let group: typeof out = [];
  let laneEnds: number[] = [];
  let groupEnd = -1;
  const flush = () => {
    for (const g of group) g.lanes = laneEnds.length;
    out.push(...group);
    group = [];
    laneEnds = [];
  };
  for (const v of sorted) {
    const end = v.startMinute + Math.max(v.durationMinutes, MIN_EVENT_MINUTES);
    if (v.startMinute >= groupEnd) flush();
    let lane = laneEnds.findIndex((e) => e <= v.startMinute);
    if (lane === -1) lane = laneEnds.push(end) - 1;
    else laneEnds[lane] = end;
    group.push({ v, lane, lanes: 0 });
    groupEnd = Math.max(groupEnd, end);
  }
  flush();
  return out;
}

/** Which dates a repeating booking skipped because someone was already booked then. */
function skippedText(dates: string[]): string {
  const what = dates.length === 1 ? "1 date that was" : `${dates.length} dates that were`;
  return `Skipped ${what} already taken: ${skippedSummary(dates, 5, shortDate)}.`;
}

/** Minutes since midnight now, in the business's time zone. */
function nowMinute(timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timeZone || undefined, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

/** How the day view splits its columns (owner, 2026-12-10): everyone together, a column per room, or per person. */
type Columns = "all" | "room" | "person";
const columnsKey = (businessId: string) => `sas.schedule.columns.${businessId}`;
function savedColumns(businessId: string | undefined): Columns {
  try {
    const v = businessId ? localStorage.getItem(columnsKey(businessId)) : null;
    return v === "room" || v === "person" ? v : "all";
  } catch {
    return "all";
  }
}

export function Schedule() {
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = todayIn(business?.timezone);
  const date = params.get("date") ?? today;
  const viewParam = params.get("view");
  const view: View = viewParam === "week" || viewParam === "month" ? viewParam : "day";
  const [visits, setVisits] = useState<Visit[] | null>(null);
  /** The dates the visits shown were loaded for ("from:to"). */
  const [loadedRange, setLoadedRange] = useState("");
  const [personal, setPersonal] = useState<BusyTime[]>([]);
  const [videoTimes, setVideoTimes] = useState<Array<Omit<BusyTime, "title">>>([]);
  const { me } = useSession();
  const [training, setTraining] = useState({ on: false, toAnswer: 0 });
  const [timeOff, setTimeOff] = useState<Array<{ id: string; userId: string; startDate: string; endDate: string; label: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const location = useLocation();
  const [notice, setNotice] = useState<string | null>(() => {
    if (!params.get("saved")) return null;
    const skipped = (location.state as { skipped?: string[] } | null)?.skipped ?? [];
    const sent = (location.state as { clientEmail?: VisitEmailResult } | null)?.clientEmail;
    return (skipped.length ? `Appointment booked. ${skippedText(skipped)}` : "Appointment booked.") + (sent?.emailed ? ` ${visitEmailNote(sent)}` : "");
  });
  // When the client couldn't be emailed about a change (no address, email not set up, a failure): said plainly.
  const [emailProblem, setEmailProblem] = useState<string | null>(() => {
    const sent = (location.state as { clientEmail?: VisitEmailResult } | null)?.clientEmail;
    return params.get("saved") && sent && !sent.emailed && sent.reason !== "unchecked" && sent.reason !== "past" ? visitEmailNote(sent) : null;
  });
  const [open, setOpen] = useState<Visit | null>(null);
  const [now, setNow] = useState(() => nowMinute(business?.timezone));
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);

  const monthStart = `${date.slice(0, 8)}01`;
  const from = view === "week" ? startOfWeek(date) : view === "month" ? startOfWeek(monthStart) : date;
  const to = view === "week" ? addDays(from, 6) : view === "month" ? addDays(from, 41) : date;

  // A late answer for a day no longer shown is dropped, so it can't replace the day picked.
  const scheduleBusinessId = business?.id;
  const load = useCallback(() => {
    if (!scheduleBusinessId) return;
    let current = true;
    scheduling
      .visits(scheduleBusinessId, from, to)
      .then((r) => {
        if (!current) return;
        setVisits(r.visits);
        setLoadedRange(`${from}:${to}`);
        setTimeOff(r.timeOff ?? []);
        setPersonal(r.busyTimes ?? []);
        setVideoTimes(r.videoTimes ?? []);
        setError(null);
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load the schedule."));
    return () => {
      current = false;
    };
  }, [scheduleBusinessId, from, to]);

  useEffect(load, [load]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  useEffect(() => {
    if (business) scheduling.staff(business.id).then((r) => setStaff(r.staff)).catch(() => {});
  }, [business]);
  // Workouts: the link, and videos waiting for an answer (nothing shows if it can't be read).
  useEffect(() => {
    setTraining({ on: false, toAnswer: 0 });
    if (!scheduleBusinessId) return;
    let current = true;
    fitness.waiting(scheduleBusinessId).then((r) => current && setTraining(r)).catch(() => {});
    return () => {
      current = false;
    };
  }, [scheduleBusinessId]);
  const [roomList, setRoomList] = useState<Room[]>([]);
  useEffect(() => {
    if (business) roomsApi.list(business.id).then((r) => setRoomList(r.rooms)).catch(() => {});
  }, [business]);
  // The last column choice, remembered on this device for each business.
  const [columns, setColumnsState] = useState<Columns>(() => savedColumns(business?.id));
  useEffect(() => setColumnsState(savedColumns(business?.id)), [business?.id]);
  function setColumns(c: Columns) {
    setColumnsState(c);
    try {
      if (business) localStorage.setItem(columnsKey(business.id), c);
    } catch {
      // Private browsing: the choice lasts until the page is closed.
    }
  }
  useEffect(() => {
    const t = setInterval(() => setNow(nowMinute(business?.timezone)), 60_000);
    setNow(nowMinute(business?.timezone));
    return () => clearInterval(t);
  }, [business?.timezone]);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
  }, [open]);
  // Opened from a client's visit list: ?open=<appointment> opens that visit once the day has loaded.
  const openParam = params.get("open");
  useEffect(() => {
    if (!openParam || !visits || loadedRange !== `${from}:${to}`) return;
    const v = visits.find((x) => x.appointmentId === openParam && x.date === date);
    if (v) {
      opener.current = null;
      setOpen(v);
    }
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.delete("open");
      return next;
    }, { replace: true });
  }, [openParam, visits, loadedRange, from, to, date, setParams]);

  if (!business) return <p role="status">Loading…</p>;
  const staffName = (id: string) => staff.find((s) => s.id === id)?.name ?? "A staff member";

  const go = (next: Partial<{ date: string; view: View }>) => {
    setNotice(null);
    closeVisit();
    setParams({ date: next.date ?? date, view: next.view ?? view });
  };
  function openVisit(v: Visit, el: HTMLElement) {
    opener.current = el;
    setOpen(v);
  }
  function closeVisit() {
    if (dialog.current?.open) dialog.current.close();
    setOpen(null);
  }
  const shift = (n: number) => {
    if (view === "day") return addDays(date, n);
    if (view === "week") return addDays(date, 7 * n);
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7)) - 1 + n;
    const ny = y + Math.floor(m / 12);
    const nm = ((m % 12) + 12) % 12;
    return `${String(ny).padStart(4, "0")}-${String(nm + 1).padStart(2, "0")}-01`;
  };
  function swipeStart(e: React.TouchEvent) {
    const t = e.touches[0];
    swipe.current = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
  }
  function swipeEnd(e: React.TouchEvent) {
    const start = swipe.current;
    const t = e.changedTouches[0];
    swipe.current = null;
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // A clear sideways swipe only: scrolling up and down through the hours never changes the date.
    if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
    go({ date: shift(dx < 0 ? 1 : -1) });
  }
  const canWrite = business.permissions.includes("schedule:write");
  const canPostOpenings = business.permissions.includes("marketing:write");
  const canEmergency = mayUseEmergency(business.role, business.permissions);
  const days = view === "week" ? Array.from({ length: 7 }, (_, i) => addDays(from, i)) : [date];

  const title =
    view === "month"
      ? `${monthName(date)} ${date.slice(0, 4)}`
      : view === "week"
        ? from.slice(0, 7) === to.slice(0, 7)
          ? `${monthName(from)} ${dayNumber(from)} – ${dayNumber(to)}, ${to.slice(0, 4)}`
          : `${monthName(from).slice(0, 3)} ${dayNumber(from)} – ${monthName(to).slice(0, 3)} ${dayNumber(to)}, ${to.slice(0, 4)}`
        : longDate(date);

  // Hours shown: 8 AM to 8 PM, widened to fit every visit in view.
  // Busy times from people's own calendars, drawn like visits (gray, not openable).
  const personalVisits: Visit[] = personal.map((b) => ({
    appointmentId: `busy-${b.id}`, date: b.date, startMinute: b.startMinute, durationMinutes: b.durationMinutes, staffUserId: b.userId, clientId: "", clientName: "Busy",
    serviceName: null, repeating: false, recurrence: null, serviceId: null, summary: "", busy: true, personal: { title: b.title },
  }));
  const videoVisits: Visit[] = videoTimes.map((t) => ({
    appointmentId: `video-${t.id}`, date: t.date, startMinute: t.startMinute, durationMinutes: t.durationMinutes, staffUserId: t.userId, clientId: "", clientName: "Answer videos",
    serviceName: null, repeating: true, recurrence: null, serviceId: null, summary: "", busy: true, personal: { title: null }, videoTime: t.userId === me?.user.id ? "mine" : "theirs",
  }));
  const calendarItems = visits ? [...visits, ...personalVisits, ...videoVisits] : null;
  const shown = (calendarItems ?? []).filter((v) => days.includes(v.date));
  const realShown = shown.filter((v) => !v.personal);
  const firstHour = Math.min(8, ...shown.map((v) => Math.floor(v.startMinute / 60)));
  const lastHour = Math.max(20, ...shown.map((v) => Math.ceil(Math.min(24 * 60, v.startMinute + Math.max(v.durationMinutes, MIN_EVENT_MINUTES)) / 60)));
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const rem = (minutes: number) => `${(minutes / 60) * HOUR_REM}rem`;
  const offIn = (day: string) => timeOff.filter((t) => t.startDate <= day && day <= t.endDate);
  const offInView = timeOff.filter((t) => t.startDate <= to && from <= t.endDate);

  // Columns: one per day; or, on the day view, one per room or per person.
  const canByRoom = roomList.length > 0;
  const canByPerson = staff.length > 1;
  const mode: Columns = view !== "day" ? "all" : columns === "room" && canByRoom ? "room" : columns === "person" && canByPerson ? "person" : "all";
  const dayVisits = (calendarItems ?? []).filter((v) => v.date === date);
  type Col = { key: string; label?: string; day: string; list: Visit[]; off: boolean; staffId?: string };
  let cols: Col[];
  if (mode === "room") {
    const known = (v: Visit) => !!v.roomId && roomList.some((r) => r.id === v.roomId);
    // Rooms show visits only: a person's own busy time takes no room.
    const dayVisits = (visits ?? []).filter((v) => v.date === date);
    cols = roomList
      .filter((r) => r.active || dayVisits.some((v) => v.roomId === r.id))
      .map((r) => ({ key: r.id, label: r.name, day: date, list: dayVisits.filter((v) => v.roomId === r.id), off: false }));
    const none = dayVisits.filter((v) => !known(v));
    if (none.length) cols.push({ key: "none", label: "No room", day: date, list: none, off: false });
  } else if (mode === "person") {
    const ids = [...staff.map((s) => s.id), ...dayVisits.map((v) => v.staffUserId).filter((id) => !staff.some((s) => s.id === id))];
    cols = [...new Set(ids)].map((id) => ({
      key: id,
      label: staffName(id),
      day: date,
      list: dayVisits.filter((v) => v.staffUserId === id),
      off: offIn(date).some((t) => t.userId === id),
      staffId: id,
    }));
  } else {
    cols = days.map((d) => ({ key: d, day: d, list: (calendarItems ?? []).filter((v) => v.date === d), off: offIn(d).length > 0 }));
  }

  function bookAt(e: React.MouseEvent<HTMLDivElement>, day: string, staffId?: string) {
    if (!canWrite || e.target !== e.currentTarget) return;
    const box = e.currentTarget.getBoundingClientRect();
    const minute = firstHour * 60 + Math.floor((((e.clientY - box.top) / box.height) * hours.length * 60) / 15) * 15;
    navigate(`/schedule/new?date=${day}&time=${minuteToTime(Math.max(0, Math.min(minute, 23 * 60 + 45)))}${staffId ? `&staff=${staffId}` : ""}`);
  }

  const busyLabel = (v: Visit) => (
    <>
      <span className="visit-time">
        {formatMinute(v.startMinute)} – {formatMinute(v.startMinute + v.durationMinutes)}
      </span>{" "}
      <span className="visit-client">Busy</span>
      {(staff.length > 1 || v.roomName) && (
        <span className="cal-event-meta">
          {staff.length > 1 && <> · {staffName(v.staffUserId)}</>}
          {v.roomName && <> · {v.roomName}</>}
        </span>
      )}
    </>
  );

  const videoLabel = (v: Visit) => (
    <>
      <span className="visit-time">
        {formatMinute(v.startMinute)} – {formatMinute(v.startMinute + v.durationMinutes)}
      </span>{" "}
      <span className="visit-client"><span aria-hidden="true">🎥 </span>Answer videos</span>
      {staff.length > 1 && <span className="cal-event-meta"> · {staffName(v.staffUserId)}</span>}
    </>
  );

  const eventLabel = (v: Visit) => (
    <>
      <span className="visit-time">
        {formatMinute(v.startMinute)} – {formatMinute(v.startMinute + v.durationMinutes)}
      </span>{" "}
      <span className="visit-client">{v.clientName}</span>{" "}
      <span className="cal-event-meta">
        {v.serviceName ?? `${v.durationMinutes} minutes`}
        {v.roomName && <> · {v.roomName}</>}
        {v.repeating && <> · <span aria-hidden="true">🔁 </span>Repeats</>}
        {v.duringTimeOff && <> · <strong>During time off</strong></>}
        {v.lesson && v.lessonMark?.attendance ? <> · {v.noShow ? <strong>Missed</strong> : attendanceText(v.lessonMark.attendance, null, false)}</> : v.noShow && <> · <strong>No-show</strong></>}
        {v.makeup && <> · Make-up</>}
        {v.lessonMark?.note && <> · <span aria-hidden="true">📝 </span>Lesson note</>}
        {v.formsNeeded && <> · <span aria-hidden="true">📋 </span>Forms needed</>}
        {v.patchTest && <> · <span aria-hidden="true">⚠️ </span>Patch test</>}
        {v.saleId && <> · <span aria-hidden="true">✅ </span>Paid</>}
        {!v.saleId && v.billing?.status === "paid" && <> · <span aria-hidden="true">✅ </span>Paid</>}
        {!v.saleId && v.billing?.status === "invoiced" && <> · <span aria-hidden="true">🧾 </span>Invoiced</>}
        {!v.saleId && v.billing?.status === "monthly" && <> · <span aria-hidden="true">🗓️ </span>Bill monthly</>}
        {v.note && <> · <span aria-hidden="true">📝 </span>{v.note.signed ? "Note signed" : "Note draft"}</>}
        {v.visitForm && <> · <span aria-hidden="true">📝 </span>{v.visitForm.finished ? "Visit form done" : "Visit form draft"}</>}
      </span>
    </>
  );

  return (
    <div className="stack schedule">
      <PageTitle>Schedule</PageTitle>
      <AgreementPrompt />
      <QuickLinks permissions={business.permissions} workouts={training.on} />
      <VideoWaiting n={training.toAnswer} />
      {business.permissions.includes("phi:read") && <ClientVisitSearch businessId={business.id} />}

      <div className="cal-toolbar">
        <div className="cal-nav" role="group" aria-label="Choose dates">
          <button className="btn btn-secondary cal-arrow" onClick={() => go({ date: shift(-1) })}>
            <span aria-hidden="true">‹</span>
            <span className="visually-hidden">Previous {view}</span>
          </button>
          <button className="btn btn-secondary" onClick={() => go({ date: today })} aria-current={date === today ? "date" : undefined}>
            Today
          </button>
          <button className="btn btn-secondary cal-arrow" onClick={() => go({ date: shift(1) })}>
            <span aria-hidden="true">›</span>
            <span className="visually-hidden">Next {view}</span>
          </button>
        </div>
        <h2 className="cal-title" aria-live="polite">
          {title}
        </h2>
        <div className="segmented" role="group" aria-label="View">
          {(["day", "week", "month"] as const).map((v) => (
            <button key={v} aria-pressed={view === v} onClick={() => go({ view: v })}>
              {v[0]!.toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>
      {view === "day" && (canByRoom || canByPerson) && (
        <div className="segmented cal-columns" role="group" aria-label="Columns">
          {(
            [
              ["all", "All together"],
              ...(canByRoom ? [["room", "By room"]] : []),
              ...(canByPerson ? [["person", "By person"]] : []),
            ] as Array<[Columns, string]>
          ).map(([c, label]) => (
            <button key={c} aria-pressed={mode === c} onClick={() => setColumns(c)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="row cal-actions">
        <div className="field" style={{ flex: "1 1 10rem" }}>
          <label htmlFor="goto">Go to date</label>
          <input id="goto" type="date" value={date} onChange={(e) => e.target.value && go({ date: e.target.value })} />
        </div>
        {canWrite && (
          <Link className="btn" to={`/schedule/new?date=${view === "month" && date.slice(0, 7) !== today.slice(0, 7) ? monthStart : date}`}>
            New appointment
          </Link>
        )}
        {canWrite && (
          <Link className="btn btn-secondary" to={view === "day" && date > today ? `/schedule/text-reminders?date=${date}` : "/schedule/text-reminders"}>
            Text reminders
          </Link>
        )}
        {canPostOpenings && view === "day" && (date === today || date === addDays(today, 1)) && (
          <Link className="btn btn-secondary" to={`/openings?date=${date}`}>
            Post openings
          </Link>
        )}
      </div>

      {notice && <Alert kind="success">{notice}</Alert>}
      {emailProblem && <Alert kind={emailProblem.startsWith("The client's email could not be sent") ? "error" : "info"}>{emailProblem}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {!visits && !error && <p role="status">Loading…</p>}

      {visits && offInView.length > 0 && (
        <div className="stack" style={{ gap: "0.5rem" }}>
          {offInView.map((t) => (
            <p key={t.id} className="time-off-note">
              <span aria-hidden="true">🌴 </span>
              {staffName(t.userId)} is off{t.label ? `: ${t.label}` : ""}
              {(t.startDate !== from || t.endDate !== to || view !== "day") && (
                <span className="hint"> ({t.startDate === t.endDate ? shortDate(t.startDate) : `${shortDate(t.startDate)} – ${shortDate(t.endDate)}`})</span>
              )}
            </p>
          ))}
        </div>
      )}

      {/* Swipe left or right on the calendar for the next or previous day, week or month (the ‹ › buttons do the same). */}
      <div className="cal-swipe" onTouchStart={swipeStart} onTouchEnd={swipeEnd}>
      {visits && view !== "month" && (
        <>
          {realShown.length === 0 && <p className="muted">{view === "day" ? "No appointments." : "No appointments this week."}</p>}
          {canWrite && <p className="hint cal-tip">Tap an empty time to book it.</p>}
          <div
            className={`cal-grid cal-${view}${mode !== "all" ? " cal-grouped" : ""}${mode !== "all" && cols.length > 2 ? " cal-many" : ""}`}
            style={{ ["--cols" as string]: cols.length, ["--hour" as string]: `${HOUR_REM}rem` }}
          >
            <div className="cal-head" aria-hidden={view === "day" ? true : undefined}>
              <div className="cal-gutter" />
              {mode !== "all" && cols.map((c) => (
                <div key={c.key} className={`cal-colhead${c.off ? " is-off" : ""}`}>
                  {c.label}
                  {c.off && <span className="cal-colhead-note">Off</span>}
                </div>
              ))}
              {mode === "all" && days.map((d) => {
                const label = (
                  <>
                    <span className="cal-dow">{SHORT_DAYS[weekdayIndex(d)]}</span>
                    <span className="cal-dnum">{dayNumber(d)}</span>
                  </>
                );
                return (
                  <div key={d} className={`cal-dayhead${d === today ? " is-today" : ""}${offIn(d).length ? " is-off" : ""}`}>
                    {view === "week" ? (
                      <button onClick={() => go({ date: d, view: "day" })} aria-current={d === today ? "date" : undefined}>
                        <span className="visually-hidden">{`${longDate(d)}. Open day`}</span>
                        <span aria-hidden="true" className="cal-dayhead-label">
                          {label}
                        </span>
                      </button>
                    ) : (
                      label
                    )}
                  </div>
                );
              })}
            </div>
            <div className="cal-body" style={{ height: rem(hours.length * 60) }}>
              <div className="cal-times" aria-hidden="true">
                {hours.map((h, i) => (
                  <span key={h} style={{ top: rem(i * 60) }}>
                    {i === 0 ? "" : hourLabel(h)}
                  </span>
                ))}
              </div>
              {cols.map((c) => (
                <div
                  key={c.key}
                  className={`cal-col${c.off ? " is-off" : ""}`}
                  role="group"
                  aria-label={c.label ? `${c.label}${c.off ? " (off)" : ""}, ${longDate(c.day)}` : longDate(c.day)}
                  onClick={(e) => bookAt(e, c.day, c.staffId)}
                >
                  {c.day === today && now >= firstHour * 60 && now <= lastHour * 60 && <div className="cal-now" style={{ top: rem(now - firstHour * 60) }} aria-hidden="true" />}
                  <ul className="cal-events">
                    {layout(c.list).map(({ v, lane, lanes }) => (
                      <li
                        key={`${v.appointmentId}:${v.date}`}
                        style={{
                          top: rem(v.startMinute - firstHour * 60),
                          height: rem(Math.max(v.durationMinutes, MIN_EVENT_MINUTES)),
                          left: `${(lane / lanes) * 100}%`,
                          width: `${100 / lanes}%`,
                        }}
                      >
                        {v.videoTime ? (
                          // Time set aside for form-check videos: your own opens them.
                          v.videoTime === "mine" ? (
                            <Link className={`cal-event is-busy is-personal${v.durationMinutes < 50 ? " is-short" : ""}`} to="/workouts">{videoLabel(v)}</Link>
                          ) : (
                            <div className={`cal-event is-busy is-personal${v.durationMinutes < 50 ? " is-short" : ""}`}>{videoLabel(v)}</div>
                          )
                        ) : v.personal ? (
                          // A busy time from someone's own calendar: its title only for its own person.
                          <div className={`cal-event is-busy is-personal${v.durationMinutes < 50 ? " is-short" : ""}`}>
                            <span className="visit-time">
                              {formatMinute(v.startMinute)} – {formatMinute(v.startMinute + v.durationMinutes)}
                            </span>{" "}
                            <span className="visit-client">{v.personal.title ? `Busy: ${v.personal.title}` : "Busy"}</span>
                            {staff.length > 1 && <span className="cal-event-meta"> · {staffName(v.staffUserId)} · own calendar</span>}
                            {staff.length <= 1 && <span className="cal-event-meta"> · own calendar</span>}
                          </div>
                        ) : v.busy ? (
                          // Another provider's visit: the time and who, nothing about the client.
                          // A provider can open it with emergency access (when covering for a colleague).
                          canEmergency ? (
                            <Link className={`cal-event is-busy${v.durationMinutes < 50 ? " is-short" : ""}`} to={`/emergency-access?visit=${v.appointmentId}`}>
                              {busyLabel(v)}
                              <span className="visually-hidden">. Emergency access</span>
                            </Link>
                          ) : (
                            <div className={`cal-event is-busy${v.durationMinutes < 50 ? " is-short" : ""}`}>{busyLabel(v)}</div>
                          )
                        ) : (
                          <button className={`cal-event tone-${colorFor(v)}${v.durationMinutes < 50 ? " is-short" : ""}${v.saleId || v.billing?.status === "paid" ? " is-paid" : ""}${v.duringTimeOff ? " is-warn" : ""}`} onClick={(e) => openVisit(v, e.currentTarget)}>
                            {eventLabel(v)}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {visits && view === "month" && (
        <table className="cal-month">
          <caption className="visually-hidden">{title}. Choose a day to see its appointments.</caption>
          <thead>
            <tr>
              {SHORT_DAYS.map((d, i) => (
                <th key={d} scope="col">
                  <span aria-hidden="true">{d.slice(0, 1)}</span>
                  <span className="cal-dow-wide" aria-hidden="true">
                    {d.slice(1)}
                  </span>
                  <span className="visually-hidden">{DAY_NAMES[i]}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 6 }, (_, w) => (
              <tr key={w}>
                {Array.from({ length: 7 }, (_, i) => {
                  const d = addDays(from, w * 7 + i);
                  const list = visits.filter((v) => v.date === d);
                  const outside = d.slice(0, 7) !== date.slice(0, 7);
                  return (
                    <td key={d} className={`${outside ? "is-outside" : ""}${d === today ? " is-today" : ""}${offIn(d).length ? " is-off" : ""}`}>
                      <button className="cal-mday" onClick={() => go({ date: d, view: "day" })} aria-current={d === today ? "date" : undefined}>
                        <span className="visually-hidden">
                          {`${longDate(d)}, ${list.length === 0 ? "no appointments" : `${list.length} ${list.length === 1 ? "appointment" : "appointments"}`}${offIn(d).length ? ", time off" : ""}`}
                        </span>
                        <span className="cal-dnum" aria-hidden="true">
                          {dayNumber(d)}
                        </span>
                        {list.length > 0 && (
                          <span className="cal-mcount" aria-hidden="true">
                            {list.length}
                          </span>
                        )}
                        <span className="cal-chips" aria-hidden="true">
                          {list.slice(0, 3).map((v) => (
                            <span key={v.appointmentId} className={v.busy ? "cal-chip is-busy" : `cal-chip tone-${colorFor(v)}`}>
                              <b>{formatMinute(v.startMinute).replace(":00", "").replace(" AM", "a").replace(" PM", "p")}</b> {v.clientName}
                            </span>
                          ))}
                          {list.length > 3 && <span className="cal-more">+{list.length - 3} more</span>}
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </div>

      <dialog
        ref={dialog}
        className="visit-dialog"
        aria-labelledby="visit-dialog-title"
        onClose={() => {
          setOpen(null);
          opener.current?.focus();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeVisit();
        }}
      >
        {open && (
          <div className="stack">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "start", flexWrap: "nowrap" }}>
              <div>
                <h2 id="visit-dialog-title" style={{ marginBottom: "0.25rem" }}>
                  {open.clientName}
                </h2>
                <p className="muted" style={{ margin: 0 }}>
                  {shortDate(open.date)}, {formatMinute(open.startMinute)} – {formatMinute(open.startMinute + open.durationMinutes)}
                  {open.serviceName && ` · ${open.serviceName}`}
                  {open.roomName && ` · ${open.roomName}`}
                </p>
              </div>
              <button className="btn btn-secondary cal-arrow" onClick={closeVisit}>
                <span aria-hidden="true">✕</span>
                <span className="visually-hidden">Close</span>
              </button>
            </div>
            <VisitActions
              key={`${open.appointmentId}:${open.date}`}
              businessId={business.id}
              practice={business.plan?.status === "practice"}
              visit={open}
              today={today}
              canWrite={canWrite}
              onDone={(msg, sent) => {
                closeVisit();
                setNotice(sent?.emailed ? `${msg} ${visitEmailNote(sent)}` : msg);
                setEmailProblem(sent && !sent.emailed && sent.reason !== "unchecked" && sent.reason !== "past" ? visitEmailNote(sent) : null);
                load();
              }}
            />
          </div>
        )}
      </dialog>
    </div>
  );
}

function VisitActions({ businessId, practice, visit, today, canWrite, onDone }: { businessId: string; practice: boolean; visit: Visit; today: string; canWrite: boolean; onDone: (message: string, clientEmail?: VisitEmailResult | null) => void }) {
  const [action, setAction] = useState<Action>(null);
  const [newDate, setNewDate] = useState(visit.date);
  const [newTime, setNewTime] = useState(minuteToTime(visit.startMinute));
  const [lastDate, setLastDate] = useState(visit.date);
  const [weeks, setWeeks] = useState(1);
  const weeklyRule = visit.recurrence?.freq === "weekly" ? visit.recurrence : null;
  const [changeTime, setChangeTime] = useState(minuteToTime(visit.startMinute));
  // Service, length and who it's with, shared by "Move or change this visit" and "Change from this visit on".
  const [details, setDetails] = useState(() => detailsOf(visit));
  const detailsChanged = details.staffUserId !== visit.staffUserId || details.serviceId !== visit.serviceId || details.durationMinutes !== visit.durationMinutes;
  const [changeWeeks, setChangeWeeks] = useState(weeklyRule?.interval ?? 1);
  const singleDay = weeklyRule?.weekdays?.length === 1 ? weeklyRule.weekdays[0]! : null;
  const [changeDay, setChangeDay] = useState<number>(singleDay ?? weekdayIndex(visit.date));
  const [anyway, setAnyway] = useState(false);
  // Email the client about a move, a change or a cancellation (owner, 2026-12-21): on unless unchecked.
  const [emailClient, setEmailClient] = useState(true);
  const emailBox = (
    <label className="choice">
      <input type="checkbox" checked={emailClient} onChange={(e) => setEmailClient(e.target.checked)} />
      <span>
        Email the client
        <span className="hint">Goes to the email address on their page.</span>
      </span>
    </label>
  );
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ message: string; conflicts: ConflictInfo[]; skip: SkipPlan | null } | null>(null);
  const base = `/api/businesses/${businessId}/appointments/${visit.appointmentId}`;
  const navigate = useNavigate();
  const { business: currentBusiness } = useCurrentBusiness();
  const canWriteNotes = currentBusiness?.permissions.includes("notes:write") ?? false;
  const soapOn = !currentBusiness?.menuOff.includes("soap");
  const canSeeClient = currentBusiness?.permissions.includes("phi:read") ?? false;
  const [late, setLate] = useState(false);
  const [chargeFee, setChargeFee] = useState(true);
  const lateTouched = useRef(false);
  const [feeSettings, setFeeSettings] = useState<PosSettings | null>(null);
  useEffect(() => {
    if (!canWrite) return;
    pos
      .settings(businessId)
      .then((s) => {
        setFeeSettings(s);
        // A cancellation within the business's notice window counts as late, unless staff say otherwise.
        const tz = currentBusiness?.timezone || "UTC";
        const [y, mo, d] = visit.date.split("-").map(Number) as [number, number, number];
        const startsAt = zonedToUtc(y, mo, d, Math.floor(visit.startMinute / 60), visit.startMinute % 60, 0, tz);
        const hoursLeft = (startsAt - Date.now()) / 3_600_000;
        // "24 hours or less" is late.
        if (!lateTouched.current) setLate(hoursLeft <= s.lateCancelHours);
      })
      .catch(() => setFeeSettings(null));
    // Only when the visit changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, visit.appointmentId, visit.date, canWrite]);
  const noShowFull = feeSettings?.noShowFullPrice === true;
  const noShowFee = feeSettings?.noShowFeeCents ?? 0;
  // Whether marking a no-show offers a charge (a set fee, or the visit's full price).
  const noShowCharges = noShowFull || noShowFee > 0;
  const lateFull = feeSettings?.lateCancelFullPrice === true;
  const lateFee = feeSettings?.lateCancelFeeCents ?? 0;
  const lateCharges = lateFull || lateFee > 0;
  const [contact, setContact] = useState<{ phone: string; email: string } | null>(null);
  useEffect(() => {
    // Phone and email are read only when a visit is opened, and each read is audited.
    if (!canSeeClient) return;
    let live = true;
    api<{ phone: string; email: string }>(`/api/businesses/${businessId}/clients/${visit.clientId}/contact`)
      .then((c) => live && setContact(c))
      .catch(() => live && setContact({ phone: "", email: "" }));
    return () => {
      live = false;
    };
  }, [businessId, visit.clientId, canSeeClient]);

  /** charge: left out when the business has no no-show fee (an online deposit is still kept); false: no fee, and the deposit goes back. */
  async function setNoShow(noShow: boolean, charge?: boolean) {
    setError(null);
    try {
      const r = await api<{ feeCents: number; depositKeptCents?: number; depositRefundedCents?: number; depositRefundFailed?: boolean }>(`${base}/no-show`, {
        body: { date: visit.date, noShow, ...(charge !== undefined ? { chargeFee: charge } : {}) },
      });
      onDone(noShow ? (r.feeCents ? `Marked as a no-show. ${formatCents(r.feeCents)} fee owed.` : "Marked as a no-show.") + depositNote(r) : "No-show mark taken off.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    }
  }

  async function waiveFee(id: string) {
    setError(null);
    try {
      await fees.waive(businessId, id);
      onDone("Fee waived.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    }
  }

  async function startNote() {
    try {
      const r = await api<{ id: string }>(`/api/businesses/${businessId}/notes`, { body: { clientId: visit.clientId, appointmentId: visit.appointmentId, visitDate: visit.date } });
      navigate(`/notes/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "note_exists") navigate(`/notes/${err.data.noteId as string}`);
      else setError(err instanceof ApiError ? err.message : "Could not start the note.");
    }
  }

  async function startVisitForm() {
    try {
      navigate(`/training-visits/${await training.start(businessId, visit)}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not start the form.");
    }
  }

  async function run<T>(e: FormEvent | null, call: () => Promise<T>, message: string | ((result: T) => string)) {
    e?.preventDefault();
    setError(null);
    setConflict(null);
    try {
      const result = await call();
      onDone(typeof message === "string" ? message : message(result), (result as { clientEmail?: VisitEmailResult | null } | undefined)?.clientEmail ?? null);
    } catch (err) {
      if (err instanceof ApiError && err.code === "conflict")
        setConflict({ message: err.message, conflicts: (err.data.conflicts as ConflictInfo[]) ?? [], skip: (err.data.skip as SkipPlan | undefined) ?? null });
      else setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    }
  }

  const repeatForever = (e: FormEvent | null, skipDates: string[] = []) =>
    run(
      e,
      () =>
        api<{ skippedDates?: string[] }>(`${base}/repeat`, {
          body: {
            recurrence: { freq: "weekly", interval: weeks, weekdays: [weekdayIndex(visit.date) as Weekday], end: { type: "never" } },
            ...(skipDates.length ? { skipDates } : {}),
          },
        }),
      (r) => `This appointment now repeats with no end date.${r.skippedDates?.length ? ` ${skippedText(r.skippedDates)}` : ""}`,
    );

  return (
    <div className="stack">
      <p style={{ margin: 0 }}>{visit.summary}</p>
      {canSeeClient && !currentBusiness?.menuOff.includes("job_addresses") && (
        <VisitAddress businessId={businessId} visit={visit} canChange={canWrite} canAdd={currentBusiness?.permissions.includes("phi:write") ?? false} onDone={onDone} />
      )}
      {canWrite && <VisitRoom businessId={businessId} visit={visit} onDone={onDone} />}
      {visit.formsNeeded && canSeeClient && (
        <p style={{ margin: 0 }}>
          <span className="badge badge-warn">Forms needed</span>{" "}
          <Link to={`/clients/${visit.clientId}#intake`}>Intake forms</Link>
        </p>
      )}
      {visit.patchTest && canSeeClient && (
        <p style={{ margin: 0 }}>
          <span className="badge badge-warn">Patch test</span> {PATCH_TEST_WARNINGS[visit.patchTest]} <Link to={`/clients/${visit.clientId}#patch-test`}>Patch test</Link>
        </p>
      )}
      {visit.deposit && canSeeClient && (
        <p style={{ margin: 0 }}>
          <strong>Online deposit:</strong> {formatCents(visit.deposit.cents)}{" "}
          {visit.deposit.status === "paid"
            ? "paid, on the client's account credit. It comes off the price at checkout."
            : visit.deposit.status === "applied"
              ? "used at checkout."
              : visit.deposit.status === "kept"
                ? "kept for the late cancellation or no-show."
                : "refunded to the client's card."}
        </p>
      )}
      {visit.makeup && <p style={{ margin: 0 }}>{makeupText(visit.makeup)}</p>}
      {visit.noShow && !visit.lessonMark?.attendance && (
        <p style={{ margin: 0 }}>
          <strong>No-show</strong> on {shortDate(visit.date)}.
          {visit.noShowFee?.feeStatus === "paid" && <> {formatCents(visit.noShowFee.feeCents)} fee paid.</>}
          {visit.noShowFee?.feeStatus === "waived" && <> Fee waived.</>}
          {visit.noShowFee?.feeStatus === "invoiced" && <> {formatCents(visit.noShowFee.feeCents)} fee on an invoice.</>}
        </p>
      )}
      {visit.noShowFee?.feeStatus === "owed" && (
        <div className="alert alert-caution stack">
          <span>
            <strong>{visit.lesson ? "Missed lesson owed:" : "No-show fee owed:"}</strong> {formatCents(visit.noShowFee.feeCents)}
          </span>
          <div className="row">
            <Link className="btn btn-secondary" to={`/checkout?clientId=${visit.clientId}&fee=${visit.noShowFee.id}`}>
              Charge the fee
            </Link>
            {canWrite && (
              <button className="btn btn-secondary" onClick={() => waiveFee(visit.noShowFee!.id)}>
                Waive the fee
              </button>
            )}
          </div>
        </div>
      )}
      {canSeeClient && (
        <section className="stack" aria-label="Client">
          {practice && <ViewAsClient businessId={businessId} client={{ id: visit.clientId, name: visit.clientName }} />}
          <div className="row">
            <Link className="btn btn-secondary" to={`/clients/${visit.clientId}`}>
              Client page
            </Link>
            {visit.workouts && (
              <Link className="btn btn-secondary" to={`/workouts/people/${visit.clientId}`}>
                Workouts
              </Link>
            )}
            {contact?.phone && (
              <>
                <a className="btn btn-secondary" href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`}>
                  Call <span className="visually-hidden">{contact.phone}</span>
                </a>
                <a className="btn btn-secondary" href={`sms:${contact.phone.replace(/[^\d+]/g, "")}`}>
                  Text <span className="visually-hidden">{contact.phone}</span>
                </a>
              </>
            )}
            {contact?.email && (
              <a className="btn btn-secondary" href={`mailto:${contact.email}`}>
                Email <span className="visually-hidden">{contact.email}</span>
              </a>
            )}
          </div>
          {contact === null ? (
            <p className="hint" role="status">
              Loading phone and email…
            </p>
          ) : contact.phone || contact.email ? (
            <p className="hint" style={{ margin: 0 }}>
              {[contact.phone, contact.email].filter(Boolean).join(" · ")}
            </p>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              No phone or email saved. Add them on the client page.
            </p>
          )}
        </section>
      )}
      {visit.lesson && canWrite && visit.date <= today && (
        <LessonMark
          businessId={businessId}
          visit={visit}
          attendance={visit.lessonMark?.attendance ?? null}
          missedChoice={visit.lessonMark?.missedChoice ?? null}
          onMarked={(_, text) => onDone(text)}
        />
      )}
      <div className="row">
        {visit.lesson && canSeeClient && (
          <Link className="btn btn-secondary" to={lessons.path(visit)}>
            {!canWriteNotes || visit.date > today ? "Open lesson" : visit.lessonMark?.note ? "Open lesson note" : "Write lesson note"}
          </Link>
        )}
        {visit.visitForm ? (
          <Link className="btn btn-secondary" to={`/training-visits/${visit.visitForm.id}`}>
            {visit.visitForm.finished ? "View visit form" : "Continue visit form"}
          </Link>
        ) : (
          visit.training &&
          !visit.note &&
          canWriteNotes && (
            <button className="btn btn-secondary" onClick={startVisitForm}>
              Fill in visit form
            </button>
          )
        )}
        {visit.note ? (
          <Link className="btn btn-secondary" to={`/notes/${visit.note.id}`}>
            {visit.note.signed ? "View SOAP note" : "Continue SOAP note"}
          </Link>
        ) : (
          !visit.training &&
          !visit.lesson &&
          !visit.visitForm &&
          canWriteNotes &&
          soapOn && (
            <button className="btn btn-secondary" onClick={startNote}>
              Write SOAP note
            </button>
          )
        )}
      </div>
      {visit.saleId ? (
        <Link className="btn btn-secondary" to={`/sales/${visit.saleId}`}>
          View receipt
        </Link>
      ) : visit.billing ? (
        <div className="stack">
          <p style={{ margin: 0 }}>
            {visit.billing.status === "monthly"
              ? "Billed monthly: this visit goes on next month's invoice. No checkout needed."
              : visit.billing.status === "invoiced"
                ? "On an invoice, waiting for payment."
                : "Paid on an invoice."}
          </p>
          <div className="row">
            {visit.billing.invoiceId && (
              <Link className="btn btn-secondary" to={`/invoices/${visit.billing.invoiceId}`}>
                View invoice
              </Link>
            )}
            {visit.billing.status === "monthly" && (
              <Link className="btn btn-secondary" to={`/checkout?appointmentId=${visit.appointmentId}&date=${visit.date}`}>
                Check out anyway
              </Link>
            )}
          </div>
        </div>
      ) : visit.makeup?.paid ? null : (
        <Link className="btn" to={`/checkout?appointmentId=${visit.appointmentId}&date=${visit.date}`}>
          Check out
        </Link>
      )}
      {canWrite && (
        <div className="row">
          <button className="btn btn-secondary" aria-pressed={action === "move"} onClick={() => setAction("move")}>
            Move or change this visit
          </button>
          <button className="btn btn-secondary" aria-pressed={action === "cancel"} onClick={() => setAction("cancel")}>
            Cancel this visit
          </button>
          {visit.lesson && (visit.lessonMark?.attendance || !visit.noShow) ? null : visit.noShow ? (
            <button className="btn btn-secondary" onClick={() => setNoShow(false)}>
              Undo no-show
            </button>
          ) : (
            visit.date <= today && (
              <button
                className="btn btn-secondary"
                aria-pressed={noShowCharges ? action === "noshow" : undefined}
                onClick={() => (noShowCharges ? setAction("noshow") : setNoShow(true))}
              >
                Mark as no-show
              </button>
            )
          )}
          {visit.repeating ? (
            <>
              <button className="btn btn-secondary" aria-pressed={action === "change"} onClick={() => setAction("change")}>
                Change from this visit on
              </button>
              <button className="btn btn-secondary" aria-pressed={action === "stop"} onClick={() => setAction("stop")}>
                Stop repeating
              </button>
            </>
          ) : (
            <button className="btn btn-secondary" aria-pressed={action === "repeat"} onClick={() => setAction("repeat")}>
              Repeat forever
            </button>
          )}
        </div>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      {conflict && (
        <ConflictAlert
          message={conflict.message}
          conflicts={conflict.conflicts}
          skip={conflict.skip}
          onSkip={action === "repeat" ? (dates) => repeatForever(null, dates) : undefined}
        />
      )}

      {action === "noshow" && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void setNoShow(true, chargeFee);
          }}
        >
          <label className="choice">
            <input type="checkbox" checked={chargeFee} onChange={(e) => setChargeFee(e.target.checked)} />
            <span>{noShowFull ? "Charge the full price of the visit" : `Charge the ${formatCents(noShowFee)} no-show fee`}</span>
          </label>
          <button className="btn" type="submit">
            Mark as no-show
          </button>
        </form>
      )}

      {action === "cancel" && (
        <form
          className="stack"
          onSubmit={(e) =>
            run(
              e,
              () =>
                api<{ waitlistOffered?: number; depositKeptCents?: number; depositRefundedCents?: number; depositRefundFailed?: boolean }>(`${base}/cancel`, {
                  body: { date: visit.date, late, emailClient, ...(late && lateCharges ? { chargeFee } : late ? {} : { chargeFee: false }) },
                }),
              (r) =>
                (late
                  ? lateCharges && chargeFee
                    ? lateFull
                      ? "Visit cancelled. The full price of the visit is owed as a late-cancel fee."
                      : `Visit cancelled. Late-cancel fee of ${formatCents(lateFee)} owed.`
                    : "Visit cancelled and recorded as a late cancellation."
                  : "Visit cancelled.") +
                depositNote(r) +
                (r.waitlistOffered ? ` The time was emailed to ${r.waitlistOffered} ${r.waitlistOffered === 1 ? "person" : "people"} on the waitlist.` : ""),
            )
          }
        >
          <p>{visit.repeating ? "Only this visit is cancelled. The rest of the series keeps going." : "This appointment will be cancelled."}</p>
          <label className="choice">
            <input
              type="checkbox"
              checked={late}
              onChange={(e) => {
                lateTouched.current = true;
                setLate(e.target.checked);
              }}
            />
            <span>
              Late cancellation
              <span className="hint">
                Kept on the client's page, so you can see who cancels late.
                {feeSettings && ` Checked for you when it is ${feeSettings.lateCancelHours} hours or less before the visit.`}
              </span>
            </span>
          </label>
          {late && lateCharges && (
            <label className="choice">
              <input type="checkbox" checked={chargeFee} onChange={(e) => setChargeFee(e.target.checked)} />
              <span>
                {lateFull ? "Charge the full price of the visit" : `Charge the ${formatCents(lateFee)} late-cancel fee`}
                {lateFull && <span className="hint">Uncheck this if the time was filled by another client.</span>}
              </span>
            </label>
          )}
          {emailBox}
          <button className="btn" type="submit">
            Cancel visit on {shortDate(visit.date)}
          </button>
        </form>
      )}

      {action === "move" && (
        <form className="stack" onSubmit={(e) => run(e, () => api(`${base}/move`, { body: { date: visit.date, newDate, newStartMinute: timeToMinute(newTime), ...details, allowOutsideHours: anyway, emailClient } }), detailsChanged ? "Visit changed." : "Visit moved.")}>
          {visit.repeating && <p style={{ margin: 0 }}>Only this visit changes. The rest of the series stays as it is.</p>}
          <Field label="New date" type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
          <Field label="New start time" type="time" step={300} value={newTime} onChange={(e) => setNewTime(e.target.value)} />
          <VisitServiceFields businessId={businessId} visit={visit} value={details} onChange={setDetails} />
          <label className="choice">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
            <span>Allow outside working hours, time off or busy times</span>
          </label>
          {emailBox}
          <button className="btn" type="submit">
            Save changes
          </button>
        </form>
      )}

      {action === "change" && (
        <form
          className="stack"
          onSubmit={(e) => {
            const patternChanged = weeklyRule && (changeWeeks !== weeklyRule.interval || (singleDay !== null && changeDay !== singleDay));
            const recurrence = patternChanged
              ? { ...weeklyRule, interval: changeWeeks, weekdays: singleDay !== null ? [changeDay as Weekday] : weeklyRule!.weekdays }
              : undefined;
            return run(
              e,
              () =>
                api(`${base}/change-from`, {
                  body: { fromDate: visit.date, startMinute: timeToMinute(changeTime), ...details, allowOutsideHours: anyway, emailClient, ...(recurrence ? { recurrence } : {}) },
                }),
              `Visits from ${shortDate(visit.date)} on were changed. Earlier visits are unchanged.`,
            );
          }}
        >
          <Alert kind="info">Changes this visit and every later one. Earlier visits stay as they are. Every future date is checked for double-booking.</Alert>
          <Field label="New start time" type="time" step={300} value={changeTime} onChange={(e) => setChangeTime(e.target.value)} />
          <VisitServiceFields businessId={businessId} visit={visit} value={details} onChange={setDetails} />
          {weeklyRule && (
            <div className="field">
              <label htmlFor={`often-${visit.appointmentId}`}>How often</label>
              <select id={`often-${visit.appointmentId}`} value={changeWeeks} onChange={(e) => setChangeWeeks(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "Every week" : `Every ${n} weeks`}
                  </option>
                ))}
              </select>
            </div>
          )}
          {singleDay !== null && (
            <div className="field">
              <label htmlFor={`day-${visit.appointmentId}`}>Day of the week</label>
              <select id={`day-${visit.appointmentId}`} value={changeDay} onChange={(e) => setChangeDay(Number(e.target.value))}>
                {DAY_NAMES.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
          <label className="choice">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
            <span>Allow outside working hours, time off or busy times</span>
          </label>
          {emailBox}
          <button className="btn" type="submit">
            Change from {shortDate(visit.date)} on
          </button>
        </form>
      )}

      {action === "stop" && (
        <form className="stack" onSubmit={(e) => run(e, () => api(`${base}/stop`, { body: { lastDate } }), "The series will stop after the last visit you chose.")}>
          <Alert kind="info">Visits after the last date are removed. Earlier visits stay.</Alert>
          <Field label="Last visit" type="date" value={lastDate} onChange={(e) => setLastDate(e.target.value)} />
          <button className="btn" type="submit">
            Stop repeating after {lastDate ? shortDate(lastDate) : "this date"}
          </button>
        </form>
      )}

      {action === "repeat" && (
        <form
          className="stack"
          onSubmit={(e) => repeatForever(e)}
        >
          <div className="field">
            <label htmlFor={`repeat-${visit.appointmentId}`}>How often</label>
            <select id={`repeat-${visit.appointmentId}`} value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "Every week" : `Every ${n} weeks`}
                </option>
              ))}
            </select>
          </div>
          <p className="hint">It repeats with no end date. Every future date is checked for double-booking first.</p>
          <button className="btn" type="submit">
            Repeat forever
          </button>
        </form>
      )}
    </div>
  );
}

/** The room a visit is in, and a way to move it to another free room (the whole series, for a repeating visit). */
function VisitRoom({ businessId, visit, onDone }: { businessId: string; visit: Visit; onDone: (message: string) => void }) {
  const [list, setList] = useState<Room[] | null>(null);
  const [choice, setChoice] = useState(visit.roomId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    roomsApi
      .list(businessId)
      .then((r) => live && setList(r.rooms.filter((x) => x.active || x.id === visit.roomId)))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [businessId, visit.roomId]);
  if (!list?.length) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await roomsApi.setVisitRoom(businessId, visit.appointmentId, choice || null);
      onDone(r.roomName ? `${visit.repeating ? "The series is" : "The visit is"} now in ${r.roomName}.` : "This visit doesn't use a room.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not change the room.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" style={{ gap: "0.5rem" }} onSubmit={save} noValidate>
      <div className="row" style={{ alignItems: "end" }}>
        <div className="field" style={{ flex: "1 1 10rem" }}>
          <label htmlFor="visit-room">Room</label>
          <select id="visit-room" value={choice} onChange={(e) => setChoice(e.target.value)} aria-describedby={visit.repeating ? "visit-room-hint" : undefined}>
            <option value="">{visit.roomId ? "Any free room" : "No room yet: pick any free room"}</option>
            {list.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.active ? "" : " (closed)"}
              </option>
            ))}
          </select>
        </div>
        <button className="btn btn-secondary" type="submit" disabled={busy || (choice !== "" && choice === visit.roomId)}>
          {busy ? "Saving…" : "Change room"}
        </button>
      </div>
      {visit.repeating && (
        <p id="visit-room-hint" className="hint" style={{ margin: 0 }}>
          Changes the room for every visit in the series.
        </p>
      )}
      {error && (
        <p className="error-text" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
    </form>
  );
}

/** What happened to an online deposit, for the message after a cancellation or no-show. */
function depositNote(r: { depositKeptCents?: number; depositRefundedCents?: number; depositRefundFailed?: boolean }): string {
  if (r.depositKeptCents) return ` The ${formatCents(r.depositKeptCents)} online deposit was kept toward it.`;
  if (r.depositRefundedCents) return ` The ${formatCents(r.depositRefundedCents)} online deposit goes back to the client's card.`;
  if (r.depositRefundFailed) return " The online deposit couldn't be refunded through Stripe just now, so it stays on the client's account credit.";
  return "";
}
