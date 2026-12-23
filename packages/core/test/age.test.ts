import { expect, it } from "vitest";
import { birthDateProblem, isAdult, ownEmailNote } from "../src/index.js";

it("18 from the birthday itself, and from March 1 for February 29", () => {
  expect(isAdult("2008-12-23", "2026-12-23")).toBe(true);
  expect(isAdult("2008-12-24", "2026-12-23")).toBe(false);
  expect(isAdult("2008-02-29", "2026-02-28")).toBe(false);
  expect(isAdult("2008-02-29", "2026-03-01")).toBe(true);
});

it("refuses dates that aren't real, are in the future or are too old", () => {
  for (const d of ["", "2001-02-30", "2027-01-01", "1899-12-31", "3/14/1990"]) expect(birthDateProblem(d, "2026-12-23")).toBe("Enter your date of birth.");
  expect(birthDateProblem("1990-03-14", "2026-12-23")).toBeNull();
});

it("tells the person themselves whether their email went, and why not", () => {
  expect(ownEmailNote({ emailed: true, to: "client" })).toBe("We emailed you about it.");
  expect(ownEmailNote({ emailed: false, reason: "no_email" })).toContain("no email address on your record");
  expect(ownEmailNote({ emailed: false, reason: "failed" })).toContain("couldn't email you");
  expect(ownEmailNote(null)).toBe("");
});
