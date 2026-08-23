import { describe, expect, it } from "vitest";

import { assertTransition, canTransition, parseAmountToMinor } from "../../src/modules/cash-in/domain.js";

describe("cash-in domain", () => {
  it("converts decimal amounts to minor units without floating point arithmetic", () => {
    expect(parseAmountToMinor("100")).toBe(10_000);
    expect(parseAmountToMinor("100.5")).toBe(10_050);
    expect(parseAmountToMinor("0.01")).toBe(1);
  });

  it("rejects invalid or non-positive amounts", () => {
    expect(() => parseAmountToMinor("0")).toThrow();
    expect(() => parseAmountToMinor("10.123")).toThrow();
    expect(() => parseAmountToMinor("-1")).toThrow();
  });

  it("allows only valid operation transitions", () => {
    expect(canTransition("PENDING", "PROCESSING")).toBe(true);
    expect(canTransition("PROCESSING", "UNKNOWN")).toBe(true);
    expect(canTransition("COMPLETED", "PROCESSING")).toBe(false);
    expect(() => assertTransition("COMPLETED", "FAILED")).toThrow();
  });
});
