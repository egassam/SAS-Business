import { describe, expect, it } from "vitest";
import { REVIEW_REQUEST_EVERY_DAYS, RETENTION, reviewRequestBlocked, reviewRequestDue, type ReviewRequestFacts, autoEmailDefaults, autoEmailDue, birthdayText, isBirthday, loyaltyEarned, parseBirthday, percent, rewardProblem, retentionNumbers, retentionStatus, suggestedNextVisit, usualGapDays, type ClientHistory } from "../src/retention.js";

const TODAY = "2026-12-02";
const h = (visits: string[], bookings: ClientHistory["bookings"] = [], extra: Partial<ClientHistory> = {}): ClientHistory => ({ visits, bookings, ...extra });

describe("usual gap", () => {
  it("is the middle gap between visits, so one long break doesn't skew it", () => {
    expect(usualGapDays(["2026-09-01", "2026-09-29", "2026-10-27", "2026-12-01"])).toBe(28);
    expect(usualGapDays(["2026-01-01", "2026-01-15", "2026-07-01"])).toBe(91); // two gaps: the middle of 14 and 167
    expect(usualGapDays(["2026-10-01", "2026-10-01"])).toBeNull(); // the same day twice is one visit
    expect(usualGapDays(["2026-10-01", "2026-10-02"])).toBe(RETENTION.minGapDays);
  });
});

describe("retention status", () => {
  it("is due a week before their usual time and late after it", () => {
    const monthly = ["2026-08-05", "2026-09-02", "2026-09-30", "2026-10-28"]; // every 28 days
    expect(retentionStatus(h(monthly), "2026-11-15")).toMatchObject({ state: "not_due", dueDate: "2026-11-25", daysLate: -10 });
    expect(retentionStatus(h(monthly), "2026-11-20")).toMatchObject({ state: "due", daysLate: -5 });
    expect(retentionStatus(h(monthly), TODAY)).toMatchObject({ state: "late", daysLate: 7, usualGapDays: 28, lastVisit: "2026-10-28" });
  });
  it("a booked visit, a skip, or 'don't suggest' takes them off the list", () => {
    const visits = ["2026-09-02", "2026-10-01"];
    expect(retentionStatus(h(visits, [{ date: "2026-12-10", bookedOn: "2026-11-01" }]), TODAY)).toMatchObject({ state: "booked", nextVisit: "2026-12-10" });
    expect(retentionStatus(h(visits, [], { snoozeUntil: "2026-12-20" }), TODAY).state).toBe("snoozed");
    expect(retentionStatus(h(visits, [], { snoozeUntil: "2026-12-01" }), TODAY).state).toBe("late");
    expect(retentionStatus(h(visits, [], { off: true }), TODAY).state).toBe("off");
  });
  it("today's booking counts as booked until it's checked out", () => {
    expect(retentionStatus(h(["2026-10-01"], [{ date: TODAY, bookedOn: "2026-11-01" }]), TODAY).state).toBe("booked");
    expect(retentionStatus(h(["2026-10-01", TODAY], [{ date: TODAY, bookedOn: "2026-11-01" }]), TODAY).state).toBe("not_due");
  });
  it("one visit: check in after a month; nothing for a year: left to campaigns", () => {
    expect(retentionStatus(h(["2026-11-01"]), TODAY)).toMatchObject({ state: "late", usualGapDays: null, dueDate: "2026-12-01" });
    expect(retentionStatus(h(["2025-11-01"]), TODAY).state).toBe("lapsed");
    expect(retentionStatus(h([]), TODAY).state).toBe("never");
    expect(retentionStatus(h(["2027-01-01"]), TODAY).state).toBe("never"); // future dates aren't visits
  });
});

describe("next visit suggestion", () => {
  it("uses their usual gap in whole weeks, on the same weekday", () => {
    expect(suggestedNextVisit(h(["2026-10-07", "2026-11-04"]), TODAY)).toBe("2026-12-30"); // 28 days
    expect(suggestedNextVisit(h(["2026-11-01", "2026-11-11"]), TODAY)).toBe("2026-12-09"); // 10 days → 1 week
    expect(suggestedNextVisit(h([]), TODAY)).toBe("2026-12-30");
  });
});

describe("retention numbers", () => {
  it("counts rebooking, new clients who came back, and who's due", () => {
    const n = retentionNumbers(
      [
        // Rebooked before leaving on 11-04 (booked that day); not on 11-18.
        h(["2026-11-04", "2026-11-18"], [{ date: "2026-11-18", bookedOn: "2026-11-04" }]),
        // New in September, came back.
        h(["2026-09-10", "2026-10-10"]),
        // New in October, hasn't come back: late.
        h(["2026-10-15"]),
        // New last week: too soon to count as "came back" or not.
        h(["2026-11-25"]),
        // Long gone.
        h(["2025-01-01"]),
      ],
      TODAY,
    );
    expect(n).toEqual({ periodDays: 90, activeClients: 4, visits: 6, rebooked: 1, newClients: 2, cameBack: 1, due: 1, late: 2 });
    expect(percent(n.rebooked, n.visits)).toBe(17);
    expect(percent(0, 0)).toBeNull();
  });
});

describe("birthdays", () => {
  it("keeps month and day only, and checks it's a real day", () => {
    expect(parseBirthday("3/14")).toBe("03-14");
    expect(parseBirthday("1985-03-14")).toBe("03-14");
    expect(parseBirthday("02-29")).toBe("02-29");
    expect(parseBirthday("02-30")).toBeNull();
    expect(parseBirthday("13/01")).toBeNull();
    expect(parseBirthday("March")).toBeNull();
    expect(birthdayText("03-14")).toBe("March 14");
  });
  it("February 29 is on the 28th in other years", () => {
    expect(isBirthday("03-14", "2026-03-14")).toBe(true);
    expect(isBirthday("02-29", "2027-02-28")).toBe(true);
    expect(isBirthday("02-29", "2028-02-28")).toBe(false);
    expect(isBirthday("02-29", "2028-02-29")).toBe(true);
  });
});

describe("automatic emails", () => {
  const monthly = ["2026-09-02", "2026-09-30", "2026-10-28"]; // due 11-25
  it("we miss you: the set number of days past their usual time, once per last visit, not for very old ones", () => {
    expect(autoEmailDue("miss_you", 7, h(monthly), "2026-12-01")).toBeNull(); // 6 days late
    expect(autoEmailDue("miss_you", 7, h(monthly), "2026-12-02")).toBe("2026-10-28");
    expect(autoEmailDue("miss_you", 7, h(monthly), "2026-12-16")).toBe("2026-10-28");
    expect(autoEmailDue("miss_you", 7, h(monthly), "2026-12-17")).toBeNull(); // more than 2 weeks after: the list covers them
    expect(autoEmailDue("miss_you", 7, h(monthly, [{ date: "2026-12-20", bookedOn: "2026-12-01" }]), "2026-12-02")).toBeNull(); // booked
    expect(autoEmailDue("miss_you", 7, h(monthly, [], { off: true }), "2026-12-02")).toBeNull();
    expect(autoEmailDue("miss_you", 0, h(monthly), "2026-11-26")).toBe("2026-10-28"); // "0" means the first day late
  });
  it("first visit: some days after, only if it's still their only visit", () => {
    expect(autoEmailDue("first_visit", 2, h(["2026-11-30"]), "2026-12-01")).toBeNull();
    expect(autoEmailDue("first_visit", 2, h(["2026-11-30"]), TODAY)).toBe("first");
    expect(autoEmailDue("first_visit", 2, h(["2026-11-30", TODAY]), TODAY)).toBeNull();
    expect(autoEmailDue("first_visit", 2, h(["2026-10-01"]), TODAY)).toBeNull(); // long ago: not when first turned on
  });
  it("birthday: on the day, once a year", () => {
    expect(autoEmailDue("birthday", 0, { ...h([]), birthday: "12-02" }, TODAY)).toBe("2026");
    expect(autoEmailDue("birthday", 0, { ...h([]), birthday: "12-03" }, TODAY)).toBeNull();
    expect(autoEmailDue("birthday", 0, h([]), TODAY)).toBeNull();
  });
  it("starts with wording in the business's words, with no health details", () => {
    const d = autoEmailDefaults("first_visit", "Healing Hands", "massage");
    expect(d.body).toContain("Healing Hands");
    expect(d.body).toContain("first massage");
    expect(d.subject).toContain("{first name}");
  });
});

describe("rewards", () => {
  it("every Nth visit, and checks the settings", () => {
    expect([1, 2, 5, 10, 20].map((n) => loyaltyEarned(n, 10))).toEqual([false, false, false, true, true]);
    expect(loyaltyEarned(10, null)).toBe(false);
    expect(rewardProblem({ loyaltyVisits: 10, loyaltyCreditCents: 2000, referralCreditCents: null })).toBeNull();
    expect(rewardProblem({ loyaltyVisits: 10, loyaltyCreditCents: null, referralCreditCents: null })).toMatch(/both/);
    expect(rewardProblem({ loyaltyVisits: 1, loyaltyCreditCents: 100, referralCreditCents: null })).toMatch(/2 to 50/);
  });
});

describe("review requests", () => {
  const f = (p: Partial<ReviewRequestFacts> = {}): ReviewRequestFacts => ({ lastVisit: "2026-12-01", lastMissed: null, owesMoney: false, off: false, lastAsked: null, thankYouSent: null, ...p });

  it("go out the day after a visit, catching up two more days, and never on the day itself", () => {
    expect(reviewRequestDue(f(), TODAY)).toBe("2026-12-01");
    expect(reviewRequestDue(f({ lastVisit: TODAY }), TODAY)).toBeNull();
    expect(reviewRequestDue(f({ lastVisit: "2026-11-29" }), TODAY)).toBe("2026-11-29");
    expect(reviewRequestDue(f({ lastVisit: "2026-11-28" }), TODAY)).toBeNull();
    expect(reviewRequestDue(f({ lastVisit: null }), TODAY)).toBeNull();
  });

  it("go to a client at most once every 6 months", () => {
    expect(reviewRequestDue(f({ lastAsked: "2026-07-01" }), TODAY)).toBeNull();
    expect(reviewRequestDue(f({ lastAsked: "2026-06-01" }), TODAY)).toBe("2026-12-01");
    expect(REVIEW_REQUEST_EVERY_DAYS).toBe(182);
  });

  it("skip a no-show or late cancel, money owed, Don't ask, and right after the thank-you", () => {
    expect(reviewRequestBlocked(f({ lastMissed: "2026-12-01" }))).toMatch(/no-show/);
    expect(reviewRequestBlocked(f({ lastMissed: "2026-11-20" }))).toBeNull(); // a later visit went fine
    expect(reviewRequestBlocked(f({ owesMoney: true }))).toMatch(/owes money/);
    expect(reviewRequestBlocked(f({ off: true }))).toMatch(/Don't ask/);
    expect(reviewRequestBlocked(f({ lastVisit: null }))).toMatch(/hasn't had a visit/);
    for (const p of [{ lastMissed: "2026-12-01" }, { owesMoney: true }, { off: true }]) expect(reviewRequestDue(f(p), TODAY)).toBeNull();
    expect(reviewRequestDue(f({ thankYouSent: "2026-11-29" }), TODAY)).toBeNull();
    expect(reviewRequestDue(f({ thankYouSent: "2026-11-28" }), TODAY)).toBe("2026-12-01");
  });

  it("start with wording that invites a reply when something wasn't right", () => {
    const d = autoEmailDefaults("review", "Healing Hands", "massage");
    expect(d.subject).toBe("How was your massage, {first name}?");
    expect(d.body).toContain("Something not right? Just reply to this email");
    expect(autoEmailDue("review", 1, h(["2026-12-01"]), TODAY)).toBeNull(); // the sender uses reviewRequestDue
  });
});
