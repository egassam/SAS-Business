import { describe, expect, it } from "vitest";
import { buildIcsCalendar, busyFromIcs, feedEventTitle, nameInitials, normalizeCalendarUrl, overlapsBusy, parseIcs } from "../src/index.js";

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
