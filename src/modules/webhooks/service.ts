import { createHmac, timingSafeEqual } from "node:crypto";

import { parseAmountToMinor } from "../cash-in/domain.js";
import { CashInRepository } from "../cash-in/repository.js";
import type { WebhookEventInput } from "../cash-in/repository.js";

export function createWebhookSignature(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function isValidWebhookSignature(payload: string, signature: string | undefined, secret: string): boolean {
  if (!signature) {
    return false;
  }

  const expected = Buffer.from(createWebhookSignature(payload, secret), "utf8");
  const received = Buffer.from(signature, "utf8");

  return expected.length === received.length && timingSafeEqual(expected, received);
}

export type WebhookInput = {
  eventId: string;
  paymentId: string;
  idempotencyKey: string | null;
  eventType: "payment.succeeded" | "payment.failed";
  amount: string;
  currency: string;
  payload: Record<string, unknown>;
};

export class WebhookService {
  constructor(private readonly repository: CashInRepository) {}

  async process(input: WebhookInput): Promise<{
    statusCode: 200;
    body: { status: string; operation_id?: string };
  }> {
    const event: WebhookEventInput = {
      eventId: input.eventId,
      paymentId: input.paymentId,
      idempotencyKey: input.idempotencyKey,
      eventType: input.eventType,
      amountMinor: parseAmountToMinor(input.amount),
      currency: input.currency,
      payload: input.payload,
    };

    const result = await this.repository.processWebhook(event);

    if (result.duplicate) {
      return { statusCode: 200, body: { status: "duplicate" } };
    }

    if (!result.matched || !result.operation) {
      return { statusCode: 200, body: { status: "accepted" } };
    }

    if (result.operation.status === "PROVIDER_CONFIRMED") {
      const completed = await this.repository.complete(result.operation.operationId);
      return {
        statusCode: 200,
        body: { status: "processed", operation_id: completed.operationId },
      };
    }

    return {
      statusCode: 200,
      body: { status: "ignored", operation_id: result.operation.operationId },
    };
  }
}
