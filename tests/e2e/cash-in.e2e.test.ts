import { randomUUID } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { createPool } from "../../src/db/pool.js";
import { InMemoryPaymentProvider } from "../../src/modules/cash-in/provider.js";
import { createWebhookSignature } from "../../src/modules/webhooks/service.js";
import { databaseUrl, prepareDatabase } from "./helpers.js";

const webhookSecret = "test-webhook-secret";
const pool = createPool(databaseUrl);

describe("cash-in API", () => {
  beforeAll(async () => {
    await prepareDatabase();
  });

  beforeEach(async () => {
    await prepareDatabase();
  });

  afterAll(async () => {
    await pool.end();
  });

  it("completes a cash-in and credits the wallet once", async () => {
    const provider = new InMemoryPaymentProvider();
    const app = createApp({ pool, provider, webhookSecret });
    const idempotencyKey = randomUUID();

    const response = await request(app)
      .post("/cash-in")
      .set("Idempotency-Key", idempotencyKey)
      .send({ user_id: "usr_abc123", amount: "100.00", currency: "PEN", payment_method: "card_xyz" });

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("completed");
    expect(response.body.new_balance).toBe("100.00");
    expect(provider.getChargeCallCount()).toBe(1);

    const ledgerCount = await pool.query("SELECT COUNT(*)::int AS count FROM ledger_entries");
    expect(ledgerCount.rows[0].count).toBe(1);
  });

  it("returns the same result for a repeated idempotent request", async () => {
    const provider = new InMemoryPaymentProvider();
    const app = createApp({ pool, provider, webhookSecret });
    const idempotencyKey = randomUUID();
    const body = { user_id: "usr_repeat", amount: "100.00", currency: "PEN", payment_method: "card_xyz" };

    const first = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);
    const second = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(provider.getChargeCallCount()).toBe(1);
  });

  it("rejects reusing a key with a different payload", async () => {
    const app = createApp({ pool, provider: new InMemoryPaymentProvider(), webhookSecret });
    const idempotencyKey = randomUUID();

    await request(app)
      .post("/cash-in")
      .set("Idempotency-Key", idempotencyKey)
      .send({ user_id: "usr_payload", amount: "100.00", currency: "PEN", payment_method: "card_xyz" });

    const response = await request(app)
      .post("/cash-in")
      .set("Idempotency-Key", idempotencyKey)
      .send({ user_id: "usr_payload", amount: "101.00", currency: "PEN", payment_method: "card_xyz" });

    expect(response.status).toBe(409);
    expect(response.body.error_code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("processes concurrent requests from two app instances only once", async () => {
    const provider = new InMemoryPaymentProvider();
    const appA = createApp({ pool, provider, webhookSecret });
    const appB = createApp({ pool, provider, webhookSecret });
    const idempotencyKey = randomUUID();
    const body = { user_id: "usr_concurrent", amount: "100.00", currency: "PEN", payment_method: "card_xyz" };

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        request(index % 2 === 0 ? appA : appB)
          .post("/cash-in")
          .set("Idempotency-Key", idempotencyKey)
          .send(body),
      ),
    );

    expect(responses.some((response) => response.status === 200)).toBe(true);
    expect(responses.every((response) => [200, 202].includes(response.status))).toBe(true);
    expect(provider.getChargeCallCount()).toBe(1);

    const wallet = await pool.query("SELECT balance_minor::int AS balance FROM wallets WHERE user_id = $1", ["usr_concurrent"]);
    const ledgerCount = await pool.query("SELECT COUNT(*)::int AS count FROM ledger_entries WHERE user_id = $1", ["usr_concurrent"]);
    expect(wallet.rows[0].balance).toBe(10_000);
    expect(ledgerCount.rows[0].count).toBe(1);
  });

  it("recovers a timeout-after-charge without charging twice", async () => {
    const provider = new InMemoryPaymentProvider();
    const app = createApp({ pool, provider, webhookSecret });
    const idempotencyKey = randomUUID();
    provider.setScenario(idempotencyKey, "timeout-after-charge");
    const body = { user_id: "usr_timeout", amount: "100.00", currency: "PEN", payment_method: "card_xyz" };

    const first = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);
    const second = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);

    expect(first.status).toBe(202);
    expect(first.body.status).toBe("unknown");
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("completed");
    expect(provider.getChargeCallCount()).toBe(2);

    const ledgerCount = await pool.query("SELECT COUNT(*)::int AS count FROM ledger_entries WHERE user_id = $1", ["usr_timeout"]);
    expect(ledgerCount.rows[0].count).toBe(1);
  });

  it("deduplicates and orders successful webhooks safely", async () => {
    const provider = new InMemoryPaymentProvider();
    const app = createApp({ pool, provider, webhookSecret });
    const idempotencyKey = randomUUID();
    const body = { user_id: "usr_webhook", amount: "100.00", currency: "PEN", payment_method: "card_xyz" };
    provider.setScenario(idempotencyKey, "timeout-after-charge");

    const initial = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);
    const payment = provider.getCharge(idempotencyKey);
    expect(initial.body.status).toBe("unknown");
    expect(payment).not.toBeNull();

    const webhook = {
      event_id: "evt_success_1",
      payment_id: payment?.paymentId,
      idempotency_key: idempotencyKey,
      event_type: "payment.succeeded",
      amount: "100.00",
      currency: "PEN",
    };
    const serialized = JSON.stringify(webhook);

    const firstWebhook = await request(app)
      .post("/webhooks/payment")
      .set("X-Webhook-Signature", createWebhookSignature(serialized, webhookSecret))
      .send(webhook);
    const duplicateWebhook = await request(app)
      .post("/webhooks/payment")
      .set("X-Webhook-Signature", createWebhookSignature(serialized, webhookSecret))
      .send(webhook);

    expect(firstWebhook.body.status).toBe("processed");
    expect(duplicateWebhook.body.status).toBe("duplicate");

    const lateFailure = {
      ...webhook,
      event_id: "evt_failure_late",
      event_type: "payment.failed",
    };
    const lateFailurePayload = JSON.stringify(lateFailure);
    const lateFailureResponse = await request(app)
      .post("/webhooks/payment")
      .set("X-Webhook-Signature", createWebhookSignature(lateFailurePayload, webhookSecret))
      .send(lateFailure);

    expect(lateFailureResponse.body.status).toBe("ignored");

    const ledgerCount = await pool.query("SELECT COUNT(*)::int AS count FROM ledger_entries WHERE user_id = $1", ["usr_webhook"]);
    expect(ledgerCount.rows[0].count).toBe(1);
  });

  it("returns a stable failure when the provider declines the payment", async () => {
    const provider = new InMemoryPaymentProvider();
    const app = createApp({ pool, provider, webhookSecret });
    const idempotencyKey = randomUUID();
    provider.setScenario(idempotencyKey, "declined");
    const body = { user_id: "usr_declined", amount: "100.00", currency: "PEN", payment_method: "card_xyz" };

    const first = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);
    const second = await request(app).post("/cash-in").set("Idempotency-Key", idempotencyKey).send(body);

    expect(first.status).toBe(422);
    expect(first.body.status).toBe("failed");
    expect(second.status).toBe(422);
    expect(second.body).toEqual(first.body);
  });
});
