import { describe, expect, it } from "vitest";
import { EMPTY_HR_OFFER_DETAILS, cleanOfferDetails, hrDocTemplates, hrOfferAcceptProblems, hrOfferLetter, hrOfferProblems, hrOfferRows, hrOfferState } from "../src/index.js";

const terms = { kind: "employee" as const, name: "Jo Fake", jobTitle: "Front desk", startDate: "2027-01-11", workState: "KS", hourlyCents: 2000, salaryCents: 0, perServiceCents: 0, commissionBps: 0 };
const details = { schedule: "Mon to Fri", location: "Main St", reportsTo: "Casey", benefits: "5 days off", conditions: "References", note: "Welcome!" };

describe("job offers", () => {
  it("fills in the letter with a readable date, from the business's wording or the app's", () => {
    const app = hrOfferLetter(null, terms, "Fake Spa");
    expect(app).toContain("position of Front desk, starting on January 11, 2027");
    expect(app).toContain("$20.00 an hour");
    expect(app).not.toContain("{{");
    expect(hrOfferLetter("Hi {{name}} in {{state}}", terms, "Fake Spa")).toBe("Hi Jo Fake in Kansas");
  });

  it("never treats a contractor as an employee", () => {
    const c = cleanOfferDetails("contractor", details);
    expect(c).toMatchObject({ reportsTo: "", benefits: "", schedule: "Mon to Fri" });
    expect(hrOfferRows({ ...terms, kind: "contractor" }, details).map(([k]) => k)).toEqual(["Work", "Pay", "Start date", "When the work is", "Where the work is", "This offer depends on"]);
    const letter = hrDocTemplates("Fake Spa").find((d) => d.kind === "contractor_offer")!.body;
    expect(letter).toContain("not an employee");
    expect(letter).not.toMatch(/\bjob\b|position|benefits|overtime|payday|I-9/i);
    expect(hrOfferRows(terms, EMPTY_HR_OFFER_DETAILS)).toHaveLength(3);
  });

  it("checks the offer and the answer", () => {
    const today = "2027-01-04";
    const ok = { ...terms, email: "jo@example.com", replyBy: "2027-01-08" };
    expect(hrOfferProblems(ok, today)).toEqual({});
    expect(hrOfferProblems({ ...ok, replyBy: today }, today)).toEqual({});
    expect(Object.keys(hrOfferProblems({ ...ok, name: "", email: "no", jobTitle: "", workState: "", hourlyCents: 0, startDate: "", replyBy: "" }, today)).sort()).toEqual(["email", "jobTitle", "name", "pay", "replyBy", "startDate", "workState"]);
    expect(hrOfferProblems({ ...ok, replyBy: "2027-01-03" }, today).replyBy).toMatch(/hasn't passed/);
    expect(hrOfferProblems({ ...ok, replyBy: "2027-01-12" }, today).replyBy).toMatch(/before the start date/);
    expect(Object.keys(hrOfferAcceptProblems({ agree: false, signature: { name: "", method: "drawn" } }))).toEqual(["agree", "signature.name", "signature.drawing"]);
    expect(hrOfferAcceptProblems({ agree: true, signature: { name: "Jo Fake", method: "typed" } })).toEqual({});
  });

  it("says where an offer stands", () => {
    const s = (o: object, today = "2027-01-04") => hrOfferState({ status: "sent", replyBy: "2027-01-04", question: false, hasPacket: false, ...o }, today);
    expect(s({})).toBe("waiting");
    expect(s({}, "2027-01-05")).toBe("expired");
    expect(s({ question: true }, "2027-01-05")).toBe("question");
    expect(s({ status: "accepted" })).toBe("accepted");
    expect(s({ status: "accepted", hasPacket: true })).toBe("paperwork");
    expect(s({ status: "withdrawn" })).toBe("withdrawn");
  });
});
