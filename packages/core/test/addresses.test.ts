import { describe, expect, it } from "vitest";
import { addressLine, addressProblem, directionsLink, sameAddress, visitWhereText } from "../src/index.js";

describe("job addresses", () => {
  it("needs a real address", () => {
    expect(addressProblem(" 12 ")).toMatch(/street, city/);
    expect(addressProblem("x".repeat(301))).toMatch(/under 300/);
    expect(addressProblem("12 Oak St, Manhattan, KS")).toBeNull();
  });
  it("knows the same place typed two ways", () => {
    expect(sameAddress("12 Oak St., Manhattan, KS 66502", "12 oak st\nManhattan KS  66502")).toBe(true);
    expect(sameAddress("12 Oak St", "14 Oak St")).toBe(false);
  });
  it("says where a visit is, and an address on it always wins", () => {
    const at = { address: null, business: "Bright Cleaning", businessAddress: "1 Main St\nManhattan, KS" };
    expect(visitWhereText({ ...at, place: "client" })).toBeNull();
    expect(visitWhereText({ ...at, place: "business" })).toBe("1 Main St, Manhattan, KS");
    expect(visitWhereText({ ...at, place: "business", businessAddress: null })).toBe("Bright Cleaning");
    expect(visitWhereText({ ...at, place: "remote" })).toBe("By phone or video");
    expect(visitWhereText({ ...at, place: "remote", address: "12 Oak St" })).toBe("12 Oak St");
  });
  it("fits on one line and opens the phone's own map app", () => {
    expect(addressLine("12 Oak St,\n Manhattan, KS\n")).toBe("12 Oak St, Manhattan, KS");
    expect(directionsLink("12 Oak St\nManhattan", "Mozilla/5.0 (iPhone)")).toBe("maps://?daddr=12%20Oak%20St%2C%20Manhattan");
    expect(directionsLink("12 Oak St", "Linux; Android 15")).toBe("geo:0,0?q=12%20Oak%20St");
    expect(directionsLink("12 Oak St", "Windows NT")).toContain("destination=12%20Oak%20St");
  });
});
