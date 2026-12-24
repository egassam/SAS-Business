import type { RefObject } from "react";
import { SERVICE_PLACE_LABELS, formatCents, formatMinute, mapLink, reachBy, type ClientVisitEvent } from "@sas/core";
import { longDate } from "../lib/dates";
import { AddToCalendar } from "./AddToCalendar";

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
    /** The business comes to the client, here. */
    jobAddress?: string | null;
    /** By phone or video. */
    remote?: boolean;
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
        address: done.jobAddress ?? (done.remote ? SERVICE_PLACE_LABELS.remote : (info.address ?? null)),
        note: `To change or cancel, use the link in your email${info.phone ? ` or call ${info.phone}` : ""}.`,
      }
    : null;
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

      {event && <AddToCalendar event={event} />}

      {done.jobAddress && (
        <p style={{ overflowWrap: "anywhere" }}>
          We'll come to <strong>{done.jobAddress}</strong>.
        </p>
      )}
      {done.remote && <p>This visit is by phone or video.</p>}
      {info.address && !done.jobAddress && !done.remote && (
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
