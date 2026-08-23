import { describe, expect, it } from "vitest";

import {
  InMemoryPaymentProvider,
  PaymentProviderTimeoutError,
} from "../../src/modules/cash-in/provider.js";

describe("InMemoryPaymentProvider", () => {
  it("does not create a second charge for the same idempotency key", async () => {
    const provider = new InMemoryPaymentProvider();
    const request = {
      idempotencyKey: "idem-1",
      amountMinor: 10_000,
      currency: "PEN",
      paymentMethod: "card_xyz",
    };

    const first = await provider.charge(request);
    const second = await provider.charge(request);

    expect(second).toEqual(first);
    expect(provider.getChargeCallCount()).toBe(2);
    expect(provider.getCharge("idem-1")?.paymentId).toBe(first.paymentId);
  });

  it("can simulate a timeout after the provider has charged", async () => {
    const provider = new InMemoryPaymentProvider();
    provider.setScenario("idem-timeout", "timeout-after-charge");

    await expect(
      provider.charge({
        idempotencyKey: "idem-timeout",
        amountMinor: 10_000,
        currency: "PEN",
        paymentMethod: "card_xyz",
      }),
    ).rejects.toBeInstanceOf(PaymentProviderTimeoutError);

    expect(await provider.findByIdempotencyKey("idem-timeout")).not.toBeNull();
  });
});
