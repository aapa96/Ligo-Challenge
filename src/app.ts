import express from "express";
import type { NextFunction, Request, Response } from "express";
import type { Pool } from "pg";
import { pinoHttp } from "pino-http";
import { z } from "zod";

import { parseAmountToMinor } from "./modules/cash-in/domain.js";
import { AppError, ValidationAppError } from "./modules/cash-in/errors.js";
import { CashInRepository } from "./modules/cash-in/repository.js";
import { CashInService } from "./modules/cash-in/service.js";
import { cashInBodySchema, webhookBodySchema } from "./modules/cash-in/schemas.js";
import type { PaymentProvider } from "./modules/cash-in/provider.js";
import { isValidWebhookSignature, WebhookService } from "./modules/webhooks/service.js";

export type AppDependencies = {
  pool: Pool;
  provider: PaymentProvider;
  webhookSecret: string;
};

function parseIdempotencyKey(request: Request): string {
  const value = request.header("Idempotency-Key");
  const parsed = z.string().uuid().safeParse(value);

  if (!parsed.success) {
    throw new ValidationAppError("Idempotency-Key must be a valid UUID");
  }

  return parsed.data;
}

function parseCashInRequest(request: Request) {
  const parsed = cashInBodySchema.safeParse(request.body);
  if (!parsed.success) {
    throw new ValidationAppError(parsed.error.issues.map((issue) => issue.message).join(", "));
  }

  let amountMinor: number;
  try {
    amountMinor = parseAmountToMinor(parsed.data.amount);
  } catch (error) {
    throw new ValidationAppError(error instanceof Error ? error.message : "Invalid amount");
  }

  return {
    userId: parsed.data.user_id,
    amountMinor,
    currency: parsed.data.currency,
    paymentMethod: parsed.data.payment_method,
    idempotencyKey: parseIdempotencyKey(request),
  };
}

function parseWebhookRequest(request: Request) {
  const parsed = webhookBodySchema.safeParse(request.body);
  if (!parsed.success) {
    throw new ValidationAppError(parsed.error.issues.map((issue) => issue.message).join(", "));
  }

  return {
    eventId: parsed.data.event_id,
    paymentId: parsed.data.payment_id,
    idempotencyKey: parsed.data.idempotency_key ?? null,
    eventType: parsed.data.event_type,
    amount: parsed.data.amount,
    currency: parsed.data.currency,
    payload: parsed.data as Record<string, unknown>,
  };
}

export function createApp(dependencies?: AppDependencies) {
  const app = express();

  app.use(
    express.json({
      verify: (request, _response, buffer) => {
        request.rawBody = Buffer.from(buffer);
      },
    }),
  );
  app.use(pinoHttp());
  app.use((request, response, next) => {
    response.setHeader("X-Correlation-Id", String(request.id));
    next();
  });

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  if (dependencies) {
    const repository = new CashInRepository(dependencies.pool);
    const cashInService = new CashInService(repository, dependencies.provider);
    const webhookService = new WebhookService(repository);

    app.post("/cash-in", async (request, response, next) => {
      try {
        const result = await cashInService.execute(parseCashInRequest(request));
        response.status(result.statusCode).json(result.body);
      } catch (error) {
        next(error);
      }
    });

    app.post("/webhooks/payment", async (request, response, next) => {
      try {
        const payload = request.rawBody?.toString("utf8") ?? JSON.stringify(request.body);
        if (!isValidWebhookSignature(payload, request.header("X-Webhook-Signature"), dependencies.webhookSecret)) {
          throw new AppError("Invalid webhook signature", "INVALID_WEBHOOK_SIGNATURE", 401);
        }

        const result = await webhookService.process(parseWebhookRequest(request));
        response.status(result.statusCode).json(result.body);
      } catch (error) {
        next(error);
      }
    });

    app.get("/operations/:operationId", async (request, response, next) => {
      try {
        const operation = await repository.findByOperationId(request.params.operationId);
        if (!operation) {
          response.status(404).json({ error_code: "NOT_FOUND" });
          return;
        }

        response.status(200).json({
          operation_id: operation.operationId,
          status: operation.status.toLowerCase(),
          amount: (operation.amountMinor / 100).toFixed(2),
          currency: operation.currency,
          ...(operation.response ? { new_balance: operation.response.new_balance } : {}),
          ...(operation.errorCode ? { error_code: operation.errorCode } : {}),
        });
      } catch (error) {
        next(error);
      }
    });
  }

  app.use((error: unknown, request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      response.status(error.statusCode).json({
        error_code: error.code,
        message: error.message,
      });
      return;
    }

    request.log.error({ err: error }, "Unhandled request error");
    response.status(500).json({
      error_code: "INTERNAL_ERROR",
      message: "Internal server error",
    });
  });

  return app;
}

export const app = createApp();
