import { randomUUID } from "node:crypto";

export type PaymentChargeRequest = {
  idempotencyKey: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
};

export type PaymentChargeResult = {
  paymentId: string;
  status: "succeeded";
};

export type PaymentScenario = "success" | "declined" | "timeout-after-charge";

export class PaymentProviderTimeoutError extends Error {
  readonly code = "PROVIDER_TIMEOUT";

  constructor() {
    super("Payment provider timed out");
    this.name = "PaymentProviderTimeoutError";
  }
}

export class PaymentProviderDeclinedError extends Error {
  readonly code = "PROVIDER_DECLINED";

  constructor() {
    super("Payment provider declined the payment");
    this.name = "PaymentProviderDeclinedError";
  }
}

export interface PaymentProvider {
  charge(request: PaymentChargeRequest): Promise<PaymentChargeResult>;
  findByIdempotencyKey(idempotencyKey: string): Promise<PaymentChargeResult | null>;
}

type StoredCharge = PaymentChargeResult & { amountMinor: number; currency: string };

export class InMemoryPaymentProvider implements PaymentProvider {
  private readonly charges = new Map<string, StoredCharge>();
  private readonly scenarios = new Map<string, PaymentScenario>();
  private totalChargeCalls = 0;

  setScenario(idempotencyKey: string, scenario: PaymentScenario): void {
    this.scenarios.set(idempotencyKey, scenario);
  }

  getChargeCallCount(): number {
    return this.totalChargeCalls;
  }

  getCharge(idempotencyKey: string): StoredCharge | null {
    return this.charges.get(idempotencyKey) ?? null;
  }

  async charge(request: PaymentChargeRequest): Promise<PaymentChargeResult> {
    this.totalChargeCalls += 1;

    const existing = this.charges.get(request.idempotencyKey);
    if (existing) {
      return { paymentId: existing.paymentId, status: existing.status };
    }

    const scenario = this.scenarios.get(request.idempotencyKey) ?? "success";

    if (scenario === "declined") {
      throw new PaymentProviderDeclinedError();
    }

    const result: StoredCharge = {
      paymentId: `pay_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      status: "succeeded",
      amountMinor: request.amountMinor,
      currency: request.currency,
    };

    this.charges.set(request.idempotencyKey, result);

    if (scenario === "timeout-after-charge") {
      throw new PaymentProviderTimeoutError();
    }

    return { paymentId: result.paymentId, status: result.status };
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentChargeResult | null> {
    const charge = this.charges.get(idempotencyKey);
    return charge ? { paymentId: charge.paymentId, status: charge.status } : null;
  }
}
