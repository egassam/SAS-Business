import { describe, expect, it } from "vitest";
import { mailErrorText } from "../src/email.js";

describe("email problems in plain words", () => {
  it("explains an untrusted certificate (usually antivirus email scanning)", () => {
    const err = Object.assign(new Error("self-signed certificate in certificate chain"), { code: "SELF_SIGNED_CERT_IN_CHAIN" });
    expect(mailErrorText(err)).toMatch(/security certificate couldn't be trusted, so nothing was sent.*antivirus.*Mail Shield/);
    expect(mailErrorText(Object.assign(new Error("x"), { code: "ESOCKET" }))).toMatch(/Couldn't reach the email server/);
  });
  it("explains a refused sign-in and an unreachable server", () => {
    expect(mailErrorText(Object.assign(new Error("Invalid login: 535 5.7.8 Username and Password not accepted"), { code: "EAUTH", responseCode: 535 }))).toMatch(/didn't accept the sign-in/);
    expect(mailErrorText(Object.assign(new Error("getaddrinfo ENOTFOUND smtp.example"), { code: "EDNS" }))).toMatch(/Couldn't reach the email server/);
  });
  it("keeps anything else, without health details", () => {
    expect(mailErrorText(new Error("452 mailbox full"))).toBe("The email could not be sent (452 mailbox full).");
  });
});
