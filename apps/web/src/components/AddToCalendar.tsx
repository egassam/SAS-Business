import { useEffect, useState } from "react";
import { clientVisitIcs, googleCalendarLink, type ClientVisitEvent } from "@sas/core";

/**
 * "Add it to your calendar" after booking a visit or class: a calendar file, made here in the browser so it never leaves
 * the phone except into its calendar, and Google's own link (without the service, since that text goes to Google).
 */
export function AddToCalendar({ event, headingLevel = 3 }: { event: ClientVisitEvent; headingLevel?: 2 | 3 }) {
  const [madeAt] = useState(() => Date.now());
  const ics = clientVisitIcs(event, madeAt);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [ics]);
  if (!fileUrl) return null;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className="stack" role="group" aria-labelledby="add-calendar-title">
      <Heading id="add-calendar-title" style={{ margin: 0, fontSize: "1.05rem" }}>
        Add it to your calendar
      </Heading>
      <div className="row">
        <a className="btn btn-secondary" href={fileUrl} download={event.kind === "class" ? "class.ics" : "appointment.ics"}>
          Apple or Outlook calendar
        </a>
        <a className="btn btn-secondary" href={googleCalendarLink(event)} target="_blank" rel="noopener noreferrer">
          Google Calendar<span className="visually-hidden"> (opens Google)</span>
        </a>
      </div>
    </div>
  );
}
