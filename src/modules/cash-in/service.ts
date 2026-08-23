import type { CashInInput, CashInResponse, Operation } from "./domain.js";
import { formatAmount } from "./domain.js";
import { IdempotencyKeyReuseError } from "./errors.js";
import { hashCashInInput } from "./hash.js";
import {
  PaymentProviderDeclinedError,
  PaymentProviderTimeoutError,
  type PaymentProvider,
} from "./provider.js";
import { CashInRepository } from "./repository.js";

export type OperationStatusResponse = {
  operation_id: string;
  status: string;
  amount: string;
  currency: string;
  new_balance?: string;
  error_code?: string;
};

export type ServiceResult = {
  statusCode: number;
  body: CashInResponse | OperationStatusResponse;
};

function toStatusResponse(operation: Operation): OperationStatusResponse {
  const body: OperationStatusResponse = {
    operation_id: operation.operationId,
    status: operation.status.toLowerCase(),
    amount: formatAmount(operation.amountMinor),
    currency: operation.currency,
  };

  if (operation.errorCode) {
    body.error_code = operation.errorCode;
  }

  return body;
}

function resultForOperation(operation: Operation): ServiceResult {
  if (operation.response) {
    return { statusCode: 200, body: operation.response };
  }

  if (operation.status === "FAILED") {
    return { statusCode: 422, body: toStatusResponse(operation) };
  }

  return { statusCode: 202, body: toStatusResponse(operation) };
}

export class CashInService {
  constructor(
    private readonly repository: CashInRepository,
    private readonly provider: PaymentProvider,
  ) {}

  async execute(input: CashInInput): Promise<ServiceResult> {
    const requestHash = hashCashInInput(input);
    const { operation: existingOrCreated } = await this.repository.findOrCreate(input, requestHash);

    if (existingOrCreated.requestHash !== requestHash) {
      throw new IdempotencyKeyReuseError();
    }

    if (existingOrCreated.status === "COMPLETED" || existingOrCreated.status === "FAILED") {
      return resultForOperation(existingOrCreated);
    }

    if (existingOrCreated.status === "PROVIDER_CONFIRMED") {
      const completed = await this.repository.complete(existingOrCreated.operationId);
      return resultForOperation(completed);
    }

    const claimed = await this.repository.claimForProcessing(existingOrCreated.operationId);
    if (!claimed) {
      const current = await this.repository.findByOperationId(existingOrCreated.operationId);
      if (!current) {
        throw new Error("Operation not found after processing claim");
      }

      if (current.status === "PROVIDER_CONFIRMED") {
        return resultForOperation(await this.repository.complete(current.operationId));
      }

      return resultForOperation(current);
    }

    try {
      const payment = await this.provider.charge({
        idempotencyKey: input.idempotencyKey,
        amountMinor: input.amountMinor,
        currency: input.currency,
        paymentMethod: input.paymentMethod,
      });

      await this.repository.markProviderConfirmed(claimed.operationId, payment.paymentId);
      return resultForOperation(await this.repository.complete(claimed.operationId));
    } catch (error) {
      if (error instanceof PaymentProviderTimeoutError) {
        const unknown = await this.repository.markUnknown(claimed.operationId, error.code);
        return resultForOperation(unknown);
      }

      if (error instanceof PaymentProviderDeclinedError) {
        const failed = await this.repository.markFailed(claimed.operationId, error.code);
        return resultForOperation(failed);
      }

      throw error;
    }
  }
}
