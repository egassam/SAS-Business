import { describe, expect, it } from "vitest";
import { logSafeUrl } from "../src/log-url.js";

describe("request addresses in the server log", () => {
  it("hides pay and card tokens and gift codes, and keeps the rest", () => {
    expect(logSafeUrl("/api/pay/abcDEF123_-x")).toBe("/api/pay/[hidden]");
    expect(logSafeUrl("/api/card/abc/confirm")).toBe("/api/card/[hidden]/confirm");
    expect(logSafeUrl("/pay/abc?x=1")).toBe("/pay/[hidden]?x=1");
    expect(logSafeUrl("/api/businesses/1/gift-certificates/lookup?code=GFT-AAAA-BBBB-CCCC")).toBe("/api/businesses/1/gift-certificates/lookup?code=[hidden]");
    expect(logSafeUrl("/api/businesses/1/clients?q=x&token=t")).toBe("/api/businesses/1/clients?q=x&token=[hidden]");
    expect(logSafeUrl("/api/health")).toBe("/api/health");
  });
});
