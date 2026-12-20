import { describe, expect, it } from "vitest";
import { buildIcsCalendar, busyFromIcs, clientVisitIcs, clientVisitTitle, googleCalendarLink, feedEventTitle, nameInitials, normalizeCalendarUrl, overlapsBusy, parseIcs } from "../src/index.js";

const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n");

describe("calendar sync", () => {
  it("titles: no client information unless the owner chose more", () => {
    const client = { name: "Jamie Rivera", service: "Swedish Massage" };
    expect(feedEventTitle("none", { client })).toBe("Appointment");
    expect(feedEventTitle("initials", { client, staffName: "Casey" })).toBe("Appointment – J.R. with Casey");
    expect(feedEventTitle("full", { client })).toBe("Jamie Rivera – Swedish Massage");
    expect(feedEventTitle("full", { client: null, staffName: "Casey" })).toBe("Appointment with Casey");
    expect(nameInitials("Lakeside Senior Center")).toBe("L.S.C.");
    expect(nameInitials("Zoë  Müller")).toBe("Z.M.");
  });

  it("a feed calendar apps can read, in UTC, that reads back the same", () => {
    const text = buildIcsCalendar({
      name: "Healing Hands, my appointments",
      timezone: "America/Chicago",
      now: Date.UTC(2026, 11, 10),
      events: [{ uid: "a1-2026-12-14@nosasbusiness.com", date: "2026-12-14", startMinute: 600, durationMinutes: 90, title: "Appointment; with Casey", url: "https://app.example.com/schedule?date=2026-12-14" }],
    });
    expect(text).toContain("DTSTART:20261214T160000Z");
    expect(text).toContain("DTEND:20261214T173000Z");
    expect(text).toContain("SUMMARY:Appointment\\; with Casey");
    expect(text).toContain("X-WR-CALNAME:Healing Hands\\, my appointments");
    expect(text.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const back = parseIcs(text, "America/Chicago", "2026-12-01");
    expect(back[0]).toMatchObject({ title: "Appointment; with Casey", schedule: { startDate: "2026-12-14", startMinute: 600, durationMinutes: 90 } });
  });

  it("only known calendar services' addresses; webcal becomes https", () => {
    expect(normalizeCalendarUrl("webcal://p42-caldav.icloud.com/published/2/abc")).toEqual({ url: "https://p42-caldav.icloud.com/published/2/abc" });
    expect(normalizeCalendarUrl(" https://calendar.google.com/calendar/ical/x%40gmail.com/private-abc/basic.ics ")).toHaveProperty("url");
    expect(normalizeCalendarUrl("https://outlook.office365.com/owa/calendar/a/b/reachcalendar.ics")).toHaveProperty("url");
    expect(normalizeCalendarUrl("http://calendar.google.com/x.ics")).toHaveProperty("error");
    expect(normalizeCalendarUrl("https://169.254.169.254/latest")).toHaveProperty("error");
    expect(normalizeCalendarUrl("https://evil.com/icloud.com")).toHaveProperty("error");
    expect(normalizeCalendarUrl("https://icloud.com.evil.com/x")).toHaveProperty("error");
    expect(normalizeCalendarUrl("not a link")).toHaveProperty("error");
  });

  it("busy times: repeating events expanded, free and all-day events left out", () => {
    const text = cal(
      ev("UID:1", "SUMMARY:Kid's soccer", "DTSTART;TZID=America/Chicago:20261215T170000", "DTEND;TZID=America/Chicago:20261215T183000", "RRULE:FREQ=WEEKLY"),
      ev("UID:2", "SUMMARY:Lunch maybe", "DTSTART:20261216T180000Z", "DTEND:20261216T190000Z", "TRANSP:TRANSPARENT"),
      ev("UID:3", "SUMMARY:Vacation", "DTSTART;VALUE=DATE:20261220", "DTEND;VALUE=DATE:20261221"),
      ev("UID:4", "SUMMARY:Dentist", "DTSTART:20261217T150000Z", "DTEND:20261217T160000Z"),
    );
    const r = busyFromIcs(text, "America/Chicago", "2026-12-14", "2026-12-31");
    expect(r.unreadable).toBe(0);
    expect(r.blocks).toEqual([
      { date: "2026-12-15", startMinute: 1020, durationMinutes: 90, title: "Kid's soccer" },
      { date: "2026-12-17", startMinute: 540, durationMinutes: 60, title: "Dentist" },
      { date: "2026-12-22", startMinute: 1020, durationMinutes: 90, title: "Kid's soccer" },
      { date: "2026-12-29", startMinute: 1020, durationMinutes: 90, title: "Kid's soccer" },
    ]);
    expect(overlapsBusy({ date: "2026-12-17", startMinute: 510, durationMinutes: 60 }, r.blocks)).toBe(true);
    expect(overlapsBusy({ date: "2026-12-17", startMinute: 600, durationMinutes: 60 }, r.blocks)).toBe(false);
    // A late event running past midnight blocks the next morning.
    expect(overlapsBusy({ date: "2026-12-18", startMinute: 0, durationMinutes: 30 }, [{ date: "2026-12-17", startMinute: 1410, durationMinutes: 60 }])).toBe(true);
  });
});

describe("a client's own visit in their calendar", () => {
  const visit = { uid: "a1-2027-03-04@nosasbusiness", date: "2027-03-04", startMinute: 600, durationMinutes: 60, timezone: "America/New_York", business: "Healing Hands", staffName: "Casey", serviceName: "Deep tissue massage", address: "12 Main St, Springfield", note: "To change or cancel, call (555) 010-0000." };

  it("names the service only when asked to", () => {
    expect(clientVisitTitle(visit)).toBe("Deep tissue massage with Casey at Healing Hands");
    expect(clientVisitTitle({ ...visit, serviceName: null, staffName: null })).toBe("Appointment at Healing Hands");
  });

  it("makes a one-visit calendar file in UTC with a reminder an hour before", () => {
    const ics = clientVisitIcs(visit, Date.UTC(2027, 0, 1));
    expect(ics).toContain("UID:a1-2027-03-04@nosasbusiness\r\n");
    expect(ics).toContain("DTSTART:20270304T150000Z"); // 10:00 in New York (EST) is 15:00 UTC
    expect(ics).toContain("DTEND:20270304T160000Z");
    expect(ics).toContain("SUMMARY:Deep tissue massage with Casey at Healing Hands");
    expect(ics).toContain("LOCATION:12 Main St\\, Springfield");
    expect(ics).toContain("TRIGGER:-PT1H");
    expect(ics.split("BEGIN:VEVENT")).toHaveLength(2);
    // Read back by the app's own reader, it lands at the same local time.
    expect(busyFromIcs(ics, "America/New_York", "2027-03-01", "2027-03-31").blocks).toEqual([expect.objectContaining({ date: "2027-03-04", startMinute: 600, durationMinutes: 60 })]);
  });

  it("never sends the service to Google", () => {
    const url = new URL(googleCalendarLink(visit));
    expect(url.host).toBe("calendar.google.com");
    expect(url.searchParams.get("text")).toBe("Appointment with Casey at Healing Hands");
    expect(url.searchParams.get("dates")).toBe("20270304T150000Z/20270304T160000Z");
    expect(url.searchParams.get("location")).toBe("12 Main St, Springfield");
    expect(url.toString()).not.toContain("massage");
  });
});
