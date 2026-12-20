import { useEffect, useState, type RefObject } from "react";
import { clientVisitIcs, formatCents, formatMinute, googleCalendarLink, mapLink, reachBy, type ClientVisitEvent } from "@sas/core";
import { longDate } from "../lib/dates";

/**
 * "You're booked!" (owner, 2026-12-20): what, with whom and when; Add to calendar (a calendar file with the
 * service, straight to the phone; Google Calendar without the service, since that text goes to Google);
 * the address with Directions; the forms link for a new client; how to change or cancel; Book another visit.
 */
export function BookedScreen({
  info,
  done,
  email,
  serviceName,
  staffName,
  headingRef,
  onAnother,
}: {
  info: { name: string; phone: string; phoneVia?: string; address?: string | null };
  done: {
    date: string;
    minute: number;
    emailed: boolean;
    changeByLink: boolean;
    depositCents: number;
    formsLink?: string | null;
    calendar?: { uid: string; timezone: string; durationMinutes: number };
  };
  email: string;
  serviceName: string | null;
  staffName: string | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onAnother: () => void;
}) {
  const event: ClientVisitEvent | null = done.calendar
    ? {
        uid: done.calendar.uid,
        date: done.date,
        startMinute: done.minute,
        durationMinutes: done.calendar.durationMinutes,
        timezone: done.calendar.timezone,
        business: info.name,
        staffName,
        serviceName,
        address: info.address ?? null,
        note: `To change or cancel, use the link in your email${info.phone ? ` or call ${info.phone}` : ""}.`,
      }
    : null;
  // The calendar file is made here, in the browser: it never leaves the phone except into its calendar.
  const [madeAt] = useState(() => Date.now());
  const ics = event ? clientVisitIcs(event, madeAt) : null;
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!ics) return setFileUrl(null);
    const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [ics]);

  return (
    <section className="card stack" aria-labelledby="done-title">
      <h2 id="done-title" ref={headingRef} tabIndex={-1}>
        You're booked!
      </h2>
      <p>
        <strong>{serviceName ?? "Your appointment"}</strong>
        {staffName ? (
          <>
            {" "}
            with <strong>{staffName}</strong>
          </>
        ) : null}{" "}
        on <strong>{longDate(done.date)}</strong> at <strong>{formatMinute(done.minute)}</strong>.
      </p>
      {done.depositCents > 0 && <p>Your {formatCents(done.depositCents)} deposit is paid. It comes off the price at your visit.</p>}
      <p>{done.emailed ? `We sent a confirmation to ${email}.` : "Please keep a note of this time."}</p>

      {event && fileUrl && (
        <div className="stack" role="group" aria-labelledby="add-calendar-title">
          <h3 id="add-calendar-title" style={{ margin: 0 }}>
            Add it to your calendar
          </h3>
          <div className="row">
            <a className="btn btn-secondary" href={fileUrl} download="appointment.ics">
              Apple or Outlook calendar
            </a>
            <a className="btn btn-secondary" href={googleCalendarLink(event)} target="_blank" rel="noopener noreferrer">
              Google Calendar<span className="visually-hidden"> (opens Google)</span>
            </a>
          </div>
        </div>
      )}

      {info.address && (
        <div className="stack">
          <h3 style={{ margin: 0 }}>Where</h3>
          <p style={{ margin: 0, whiteSpace: "pre-line" }}>{info.address}</p>
          <a className="btn btn-secondary" href={mapLink(info.address)} target="_blank" rel="noopener noreferrer">
            Directions<span className="visually-hidden"> (opens a map)</span>
          </a>
        </div>
      )}

      {done.formsLink && (
        <div className="stack">
          <h3 style={{ margin: 0 }}>Before your visit</h3>
          <p style={{ margin: 0 }}>Please fill out your forms, so your visit can start on time.</p>
          <a className="btn" href={done.formsLink}>
            Fill out your forms
          </a>
        </div>
      )}

      {done.changeByLink ? (
        <p>To change or cancel, use the link in your email, up to 24 hours before your appointment{info.phone ? `. After that, ${reachBy(info.phoneVia, info.phone)}.` : "."}</p>
      ) : (
        info.phone && <p>To change or cancel, {reachBy(info.phoneVia, info.phone)}.</p>
      )}
      <button type="button" className="btn btn-secondary btn-block" onClick={onAnother}>
        Book another visit
      </button>
    </section>
  );
}
