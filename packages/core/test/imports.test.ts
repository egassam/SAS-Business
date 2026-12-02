import { describe, expect, it } from "vitest";
import {
  parseAmountCents,
  parseCustomerBalances,
  detectClientColumns,
  findHeaderRow,
  matchClientByTitle,
  parseCsv,
  parseIcs,
  rowsToClients,
  utcToZoned,
  zonedToUtc,
} from "../src/imports.js";
import { describeSchedule, occurrencesBetween } from "../src/recurrence.js";

describe("CSV", () => {
  it("handles quotes, commas, doubled quotes, line breaks and CRLF", () => {
    const rows = parseCsv('﻿Name,Note\r\n"Rivera, Jamie","said ""hi""\nthen left"\r\nMorgan Lee,ok\r\n');
    expect(rows).toEqual([
      ["Name", "Note"],
      ["Rivera, Jamie", 'said "hi"\nthen left'],
      ["Morgan Lee", "ok"],
    ]);
  });
  it("detects semicolon-separated files", () => {
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("QuickBooks customer lists", () => {
  // Shaped like a QuickBooks Online "Customer Contact List" export.
  const csv = [
    "Customer Contact List",
    "Healing Hands Massage",
    "",
    "Customer,Phone Numbers,Email,Full Name,Billing Address",
    '"Rivera, Jamie","Phone: (555) 010-1234 Mobile: (555) 010-9999",jamie@example.com,Jamie Rivera,"1 Main St"',
    "Morgan Lee,555-010-2222,,Morgan Lee,",
    "Morgan Lee,555-010-2222,,Morgan Lee,",
    ",,,,",
    "TOTAL,,,,",
  ].join("\n");

  it("finds the header row below the report title", () => {
    expect(findHeaderRow(parseCsv(csv))).toBe(3);
  });

  it("maps columns and cleans up names, phones and emails", () => {
    const rows = parseCsv(csv);
    const cols = detectClientColumns(rows[3]!);
    expect(cols).toMatchObject({ name: 0, phone: 1, email: 2 });
    expect(rowsToClients(rows, 3, cols)).toEqual([
      { name: "Rivera, Jamie", phone: "(555) 010-1234", email: "jamie@example.com" },
      { name: "Morgan Lee", phone: "555-010-2222", email: "" },
    ]);
  });

  it("joins first and last name columns when there is no full name", () => {
    const rows = parseCsv("First Name,Last Name,Mobile\nAvery,Stone,555-010-3333");
    const cols = detectClientColumns(rows[0]!);
    expect(rowsToClients(rows, 0, cols)).toEqual([{ name: "Avery Stone", phone: "555-010-3333", email: "" }]);
  });
});

describe("time zones", () => {
  it("converts between wall time and instants, across daylight saving", () => {
    const summer = zonedToUtc(2026, 7, 1, 10, 0, 0, "America/Chicago");
    expect(new Date(summer).toISOString()).toBe("2026-07-01T15:00:00.000Z");
    const winter = zonedToUtc(2026, 12, 1, 10, 0, 0, "America/Chicago");
    expect(new Date(winter).toISOString()).toBe("2026-12-01T16:00:00.000Z");
    expect(utcToZoned(winter, "America/Chicago")).toEqual({ date: "2026-12-01", minute: 600 });
  });
});

const ics = (...events: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Google Inc//Google Calendar 70.9054//EN", ...events, "END:VCALENDAR"].join("\r\n");
const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const TZ = "America/Chicago";
const FROM = "2026-11-29";

describe("Google Calendar files", () => {
  it("imports a weekly event with no end as a series that repeats forever", () => {
    const [ev] = parseIcs(ics(vevent("UID:a1", "SUMMARY:Jamie Rivera - 60 min", "DTSTART;TZID=America/Chicago:20261201T100000", "DTEND;TZID=America/Chicago:20261201T110000", "RRULE:FREQ=WEEKLY;BYDAY=TU")), TZ, FROM);
    expect(ev!.problem).toBeUndefined();
    expect(describeSchedule(ev!.schedule)).toBe("Every week on Tuesday at 10:00 AM, forever");
    expect(occurrencesBetween(ev!.schedule, "2056-01-01", "2056-01-31")).toHaveLength(4);
  });

  it("reads UTC times into the business's time zone, keeping 10 AM across daylight saving", () => {
    const [ev] = parseIcs(ics(vevent("UID:a2", "SUMMARY:Morgan", "DTSTART:20261201T160000Z", "DTEND:20261201T170000Z", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU")), TZ, FROM);
    expect(ev!.schedule).toMatchObject({ startDate: "2026-12-01", startMinute: 600, durationMinutes: 60 });
    expect(describeSchedule(ev!.schedule)).toBe("Every 2 weeks on Tuesday at 10:00 AM, forever");
  });

  it("keeps end dates, counts, skipped dates and moved visits", () => {
    const events = parseIcs(
      ics(
        vevent("UID:s1", "SUMMARY:Avery Stone", "DTSTART;TZID=America/Chicago:20261202T140000", "DTEND;TZID=America/Chicago:20261202T153000",
          "RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270301T055959Z", "EXDATE;TZID=America/Chicago:20261209T140000"),
        vevent("UID:s1", "SUMMARY:Avery Stone", "RECURRENCE-ID;TZID=America/Chicago:20261216T140000", "DTSTART;TZID=America/Chicago:20261217T090000", "DTEND;TZID=America/Chicago:20261217T103000"),
        vevent("UID:s2", "SUMMARY:Count series", "DTSTART;TZID=America/Chicago:20261203T090000", "DURATION:PT45M", "RRULE:FREQ=WEEKLY;COUNT=3"),
      ),
      TZ,
      FROM,
    );
    const series = events.find((e) => e.title === "Avery Stone" && e.schedule.recurrence)!;
    expect(series.schedule.recurrence!.end).toEqual({ type: "until", date: "2027-02-28" });
    expect(series.schedule.durationMinutes).toBe(90);
    expect(occurrencesBetween(series.schedule, "2026-12-01", "2026-12-31")).toEqual(["2026-12-02", "2026-12-23", "2026-12-30"]);
    const moved = events.find((e) => e.title === "Avery Stone" && !e.schedule.recurrence)!;
    expect(moved.schedule).toMatchObject({ startDate: "2026-12-17", startMinute: 540, durationMinutes: 90 });
    const count = events.find((e) => e.title === "Count series")!;
    expect(describeSchedule(count.schedule)).toBe("Every week on Thursday at 9:00 AM, for 3 appointments");
  });

  it("reads monthly patterns", () => {
    const [second, byDate] = parseIcs(
      ics(
        vevent("UID:m1", "SUMMARY:Monthly", "DTSTART;TZID=America/Chicago:20261208T100000", "DTEND;TZID=America/Chicago:20261208T110000", "RRULE:FREQ=MONTHLY;BYDAY=2TU"),
        vevent("UID:m2", "SUMMARY:On the 15th", "DTSTART;TZID=America/Chicago:20261215T100000", "DTEND;TZID=America/Chicago:20261215T110000", "RRULE:FREQ=MONTHLY;BYMONTHDAY=15"),
      ),
      TZ,
      FROM,
    );
    expect(describeSchedule(second!.schedule)).toBe("Every month on the second Tuesday at 10:00 AM, forever");
    expect(describeSchedule(byDate!.schedule)).toBe("Every month on day 15 at 10:00 AM, forever");
  });

  it("explains events it cannot import, and skips cancelled and past ones", () => {
    const events = parseIcs(
      ics(
        vevent("UID:x1", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261225", "DTEND;VALUE=DATE:20261226"),
        vevent("UID:x2", "SUMMARY:Odd", "DTSTART;TZID=America/Chicago:20261201T100000", "DTEND;TZID=America/Chicago:20261201T110000", "RRULE:FREQ=WEEKLY;INTERVAL=10"),
        vevent("UID:x3", "SUMMARY:Cancelled", "STATUS:CANCELLED", "DTSTART;TZID=America/Chicago:20261201T100000", "DTEND;TZID=America/Chicago:20261201T110000"),
        vevent("UID:x4", "SUMMARY:Last year", "DTSTART;TZID=America/Chicago:20251201T100000", "DTEND;TZID=America/Chicago:20251201T110000"),
      ),
      TZ,
      FROM,
    );
    expect(events.map((e) => [e.title, e.problem])).toEqual([
      ["Holiday", "All-day events are not appointments."],
      ["Odd", "Weekly appointments can repeat every 1 to 8 weeks."],
    ]);
  });

  it("starts an older weekly series at its next visit, keeping its every-2-weeks rhythm", () => {
    const [ev] = parseIcs(ics(vevent("UID:o1", "SUMMARY:Old", "DTSTART;TZID=America/Chicago:20250107T100000", "DTEND;TZID=America/Chicago:20250107T110000", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU")), TZ, FROM);
    const start = ev!.schedule.startDate;
    expect(start >= FROM).toBe(true);
    const weeks = (Date.parse(start) - Date.parse("2025-01-07")) / (7 * 86400000);
    expect(weeks % 2).toBe(0);
  });

  it("handles folded lines and escaped text", () => {
    const [ev] = parseIcs(ics(vevent("UID:f1", "SUMMARY:Jamie\\, deep", " tissue", "DTSTART:20261201T160000Z", "DTEND:20261201T170000Z")), TZ, FROM);
    expect(ev!.title).toBe("Jamie, deeptissue");
  });
});

describe("matching events to clients", () => {
  const clients = [{ name: "Jamie Rivera" }, { name: "Jamie" }, { name: "Morgan Lee" }];
  it("finds the longest client name in the title", () => {
    expect(matchClientByTitle("Massage - Jamie Rivera (60)", clients)?.name).toBe("Jamie Rivera");
    expect(matchClientByTitle("jamie rivera", clients)?.name).toBe("Jamie Rivera");
    expect(matchClientByTitle("Dentist", clients)).toBeNull();
    expect(matchClientByTitle("Morganite order", clients)).toBeNull();
  });
});

describe("customer balances from QuickBooks", () => {
  it("reads amounts the ways QuickBooks writes them", () => {
    expect(parseAmountCents("-125.00")).toBe(-12500);
    expect(parseAmountCents("(125.00)")).toBe(-12500);
    expect(parseAmountCents("$1,250.5")).toBe(125050);
    expect(parseAmountCents("-$5")).toBe(-500);
    expect(parseAmountCents("$-5.25")).toBe(-525);
    expect(parseAmountCents("0.00")).toBe(0);
    expect(parseAmountCents("Dec 1, 26")).toBeNull();
    expect(parseAmountCents("")).toBeNull();
  });
  it("reads the QuickBooks Online Customer Balance Summary (titles, blank rows, total)", () => {
    const rows = [
      ["Healing Hands Massage"],
      ["Customer Balance Summary"],
      ["All Dates"],
      [""],
      ["", "Total"],
      ["Jamie Rivera", "-125.00"],
      ["Lakeside Senior Center", "640.00"],
      ["Sam Lee", "(40.00)"],
      ["Paid Up Person", "0.00"],
      ["TOTAL", "$475.00"],
    ];
    expect(parseCustomerBalances(rows)).toEqual([
      { name: "Jamie Rivera", cents: -12500 },
      { name: "Lakeside Senior Center", cents: 64000 },
      { name: "Sam Lee", cents: -4000 },
    ]);
  });
  it("reads QuickBooks Desktop (the column is headed with the date) and customer lists with Open balance", () => {
    expect(parseCustomerBalances([["Customer Balance Summary"], ["As of December 1, 2026"], ["", "Dec 1, 26"], ["Jamie Rivera", "-125.00"], ["Total", "-125.00"]])).toEqual([{ name: "Jamie Rivera", cents: -12500 }]);
    expect(parseCustomerBalances([["Name", "Phone", "Email", "Open balance"], ["Jamie Rivera", "555-0100", "j@example.com", "-75.50"], ["Sam Lee", "", "", "0"]])).toEqual([{ name: "Jamie Rivera", cents: -7550 }]);
    expect(parseCustomerBalances([["Name", "Phone"], ["Jamie Rivera", "call me"]])).toBeNull();
  });
});
