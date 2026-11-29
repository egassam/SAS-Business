import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FieldCrypto } from "../src/crypto.js";

const crypto = new FieldCrypto(randomBytes(32).toString("base64"));

describe("FieldCrypto", () => {
  it("round-trips and never repeats ciphertext", () => {
    const a = crypto.encrypt("Jane Doe");
    const b = crypto.encrypt("Jane Doe");
    expect(a).not.toBe(b);
    expect(a).not.toContain("Jane");
    expect(crypto.decrypt(a)).toBe("Jane Doe");
  });
  it("rejects tampered ciphertext", () => {
    const parts = crypto.encrypt("secret").split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => crypto.decrypt(parts.join("."))).toThrow();
  });
  it("cannot be read with a different key", () => {
    const other = new FieldCrypto(randomBytes(32).toString("base64"));
    expect(() => other.decrypt(crypto.encrypt("secret"))).toThrow();
  });
  it("lookup hashes are stable and case-insensitive", () => {
    expect(crypto.lookup("A@Example.com ")).toBe(crypto.lookup("a@example.com"));
  });
});
