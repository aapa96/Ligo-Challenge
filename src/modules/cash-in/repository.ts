import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import { assertTransition } from "./domain.js";
import type { CashInInput, CashInResponse, Operation, OperationStatus } from "./domain.js";
import { withTransaction } from "../../db/transaction.js";

type OperationRow = QueryResultRow & {
  operation_id: string;
  idempotency_key: string;
  request_hash: string;
  user_id: string;
  amount_minor: string;
  currency: string;
  payment_method: string;
  status: OperationStatus;
  provider_payment_id: string | null;
  response: CashInResponse | null;
  error_code: string | null;
};

export type WebhookEventInput = {
  eventId: string;
  paymentId: string;
  idempotencyKey: string | null;
  eventType: "payment.succeeded" | "payment.failed";
  amountMinor: number;
  currency: string;
  payload: Record<string, unknown>;
};

function mapOperation(row: OperationRow): Operation {
  return {
    operationId: row.operation_id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    userId: row.user_id,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    paymentMethod: row.payment_method,
    status: row.status,
    providerPaymentId: row.provider_payment_id,
    response: row.response,
    errorCode: row.error_code,
  };
}

function requireOperationRow(rows: OperationRow[], message: string): OperationRow {
  const row = rows[0];
  if (!row) {
    throw new Error(message);
  }

  return row;
}

async function selectOperation(client: Pool | PoolClient, operationId: string, forUpdate = false): Promise<Operation | null> {
  const result = await client.query<OperationRow>(
    `SELECT operation_id, idempotency_key, request_hash, user_id, amount_minor, currency,
            payment_method, status, provider_payment_id, response, error_code
       FROM operations
      WHERE operation_id = $1${forUpdate ? " FOR UPDATE" : ""}`,
    [operationId],
  );

  return result.rows[0] ? mapOperation(result.rows[0]) : null;
}

export class CashInRepository {
  constructor(private readonly pool: Pool) {}

  async findOrCreate(input: CashInInput, requestHash: string): Promise<{ operation: Operation; created: boolean }> {
    const operationId = `op_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const inserted = await this.pool.query<OperationRow>(
      `INSERT INTO operations (
         operation_id, idempotency_key, request_hash, user_id, amount_minor,
         currency, payment_method, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING')
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                 currency, payment_method, status, provider_payment_id, response, error_code`,
      [operationId, input.idempotencyKey, requestHash, input.userId, input.amountMinor, input.currency, input.paymentMethod],
    );

    if (inserted.rows[0]) {
      return { operation: mapOperation(inserted.rows[0]), created: true };
    }

    const existing = await this.pool.query<OperationRow>(
      `SELECT operation_id, idempotency_key, request_hash, user_id, amount_minor,
              currency, payment_method, status, provider_payment_id, response, error_code
         FROM operations
        WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );

    if (!existing.rows[0]) {
      throw new Error("Operation disappeared after idempotency conflict");
    }

    return { operation: mapOperation(existing.rows[0]), created: false };
  }

  async claimForProcessing(operationId: string): Promise<Operation | null> {
    const result = await this.pool.query<OperationRow>(
      `UPDATE operations
          SET status = 'PROCESSING', updated_at = NOW()
        WHERE operation_id = $1
          AND status IN ('PENDING', 'UNKNOWN')
      RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                currency, payment_method, status, provider_payment_id, response, error_code`,
      [operationId],
    );

    return result.rows[0] ? mapOperation(result.rows[0]) : null;
  }

  async markProviderConfirmed(operationId: string, providerPaymentId: string): Promise<Operation> {
    return withTransaction(this.pool, async (client) => {
      const operation = await selectOperation(client, operationId, true);
      if (!operation) {
        throw new Error("Operation not found");
      }

      if (operation.providerPaymentId && operation.providerPaymentId !== providerPaymentId) {
        throw new Error("Provider payment does not match operation");
      }

      if (operation.status === "COMPLETED" || operation.status === "PROVIDER_CONFIRMED") {
        return operation;
      }

      assertTransition(operation.status, "PROVIDER_CONFIRMED");
      const result = await client.query<OperationRow>(
        `UPDATE operations
            SET status = 'PROVIDER_CONFIRMED', provider_payment_id = $2, updated_at = NOW()
          WHERE operation_id = $1
        RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                  currency, payment_method, status, provider_payment_id, response, error_code`,
        [operationId, providerPaymentId],
      );

      return mapOperation(requireOperationRow(result.rows, "Operation update returned no row"));
    });
  }

  async markUnknown(operationId: string, errorCode: string): Promise<Operation> {
    const result = await this.pool.query<OperationRow>(
      `UPDATE operations
          SET status = CASE WHEN status = 'PROCESSING' THEN 'UNKNOWN' ELSE status END,
              error_code = $2,
              updated_at = NOW()
        WHERE operation_id = $1
      RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                currency, payment_method, status, provider_payment_id, response, error_code`,
      [operationId, errorCode],
    );

    if (!result.rows[0]) {
      throw new Error("Operation not found");
    }

    return mapOperation(requireOperationRow(result.rows, "Operation update returned no row"));
  }

  async markFailed(operationId: string, errorCode: string): Promise<Operation> {
    return withTransaction(this.pool, async (client) => {
      const operation = await selectOperation(client, operationId, true);
      if (!operation) {
        throw new Error("Operation not found");
      }

      if (operation.status === "COMPLETED" || operation.status === "FAILED") {
        return operation;
      }

      assertTransition(operation.status, "FAILED");
      const result = await client.query<OperationRow>(
        `UPDATE operations
            SET status = 'FAILED', error_code = $2, updated_at = NOW()
          WHERE operation_id = $1
        RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                  currency, payment_method, status, provider_payment_id, response, error_code`,
        [operationId, errorCode],
      );

      return mapOperation(requireOperationRow(result.rows, "Operation update returned no row"));
    });
  }

  async complete(operationId: string): Promise<Operation> {
    return withTransaction(this.pool, async (client) => {
      const operation = await selectOperation(client, operationId, true);
      if (!operation) {
        throw new Error("Operation not found");
      }

      if (operation.status === "COMPLETED") {
        return operation;
      }

      if (operation.status !== "PROVIDER_CONFIRMED") {
        throw new Error(`Cannot complete operation in status ${operation.status}`);
      }

      await client.query(
        `INSERT INTO wallets (user_id, currency)
         VALUES ($1, $2)
         ON CONFLICT (user_id, currency) DO NOTHING`,
        [operation.userId, operation.currency],
      );

      const wallet = await client.query<{ balance_minor: string }>(
        `SELECT balance_minor
           FROM wallets
          WHERE user_id = $1 AND currency = $2
          FOR UPDATE`,
        [operation.userId, operation.currency],
      );

      if (!wallet.rows[0]) {
        throw new Error("Wallet not found after creation");
      }

      const ledger = await client.query(
        `INSERT INTO ledger_entries (operation_id, user_id, currency, amount_minor, entry_type)
         VALUES ($1, $2, $3, $4, 'CASH_IN')
         ON CONFLICT (operation_id) DO NOTHING
         RETURNING ledger_entry_id`,
        [operation.operationId, operation.userId, operation.currency, operation.amountMinor],
      );

      let newBalanceMinor = Number(wallet.rows[0].balance_minor);
      if (ledger.rowCount === 1) {
        newBalanceMinor += operation.amountMinor;
        await client.query(
          `UPDATE wallets
              SET balance_minor = $3, updated_at = NOW()
            WHERE user_id = $1 AND currency = $2`,
          [operation.userId, operation.currency, newBalanceMinor],
        );
      }

      const response: CashInResponse = {
        operation_id: operation.operationId,
        status: "completed",
        amount: (operation.amountMinor / 100).toFixed(2),
        currency: operation.currency,
        new_balance: (newBalanceMinor / 100).toFixed(2),
      };

      const result = await client.query<OperationRow>(
        `UPDATE operations
            SET status = 'COMPLETED', response = $2::jsonb, error_code = NULL, updated_at = NOW()
          WHERE operation_id = $1
        RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                  currency, payment_method, status, provider_payment_id, response, error_code`,
        [operationId, JSON.stringify(response)],
      );

      return mapOperation(requireOperationRow(result.rows, "Operation completion returned no row"));
    });
  }

  async findByOperationId(operationId: string): Promise<Operation | null> {
    return selectOperation(this.pool, operationId);
  }

  async findByProviderPaymentId(providerPaymentId: string, client?: PoolClient): Promise<Operation | null> {
    const executor = client ?? this.pool;
    const result = await executor.query<OperationRow>(
      `SELECT operation_id, idempotency_key, request_hash, user_id, amount_minor,
              currency, payment_method, status, provider_payment_id, response, error_code
         FROM operations
        WHERE provider_payment_id = $1`,
      [providerPaymentId],
    );

    return result.rows[0] ? mapOperation(result.rows[0]) : null;
  }

  async processWebhook(event: WebhookEventInput): Promise<{
    duplicate: boolean;
    matched: boolean;
    operation: Operation | null;
  }> {
    return withTransaction(this.pool, async (client) => {
      const inserted = await client.query(
        `INSERT INTO webhook_events (
           provider_event_id, provider_payment_id, idempotency_key, event_type, payload
         ) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (provider_event_id) DO NOTHING
         RETURNING provider_event_id`,
        [event.eventId, event.paymentId, event.idempotencyKey, event.eventType, JSON.stringify(event.payload)],
      );

      if (inserted.rowCount === 0) {
        return { duplicate: true, matched: true, operation: null };
      }

      const result = await client.query<OperationRow>(
        `SELECT operation_id, idempotency_key, request_hash, user_id, amount_minor,
                currency, payment_method, status, provider_payment_id, response, error_code
           FROM operations
          WHERE provider_payment_id = $1
             OR idempotency_key = $2
          ORDER BY CASE WHEN provider_payment_id = $1 THEN 0 ELSE 1 END
          LIMIT 1
          FOR UPDATE`,
        [event.paymentId, event.idempotencyKey],
      );

      if (!result.rows[0]) {
        return { duplicate: false, matched: false, operation: null };
      }

      const operation = mapOperation(result.rows[0]);
      if (operation.amountMinor !== event.amountMinor || operation.currency !== event.currency) {
        throw new Error("Webhook amount or currency does not match operation");
      }

      if (event.eventType === "payment.succeeded") {
        if (operation.status === "COMPLETED" || operation.status === "PROVIDER_CONFIRMED") {
          return { duplicate: false, matched: true, operation };
        }

        assertTransition(operation.status, "PROVIDER_CONFIRMED");
        const updated = await client.query<OperationRow>(
          `UPDATE operations
              SET status = 'PROVIDER_CONFIRMED', provider_payment_id = $2,
                  error_code = NULL, updated_at = NOW()
            WHERE operation_id = $1
          RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                    currency, payment_method, status, provider_payment_id, response, error_code`,
          [operation.operationId, event.paymentId],
        );

        return {
          duplicate: false,
          matched: true,
          operation: mapOperation(requireOperationRow(updated.rows, "Webhook update returned no row")),
        };
      }

      if (operation.status === "COMPLETED" || operation.status === "PROVIDER_CONFIRMED" || operation.status === "FAILED") {
        return { duplicate: false, matched: true, operation };
      }

      assertTransition(operation.status, "FAILED");
      const updated = await client.query<OperationRow>(
        `UPDATE operations
            SET status = 'FAILED', provider_payment_id = COALESCE(provider_payment_id, $2),
                error_code = 'PROVIDER_DECLINED', updated_at = NOW()
          WHERE operation_id = $1
        RETURNING operation_id, idempotency_key, request_hash, user_id, amount_minor,
                  currency, payment_method, status, provider_payment_id, response, error_code`,
        [operation.operationId, event.paymentId],
      );

      return {
        duplicate: false,
        matched: true,
        operation: mapOperation(requireOperationRow(updated.rows, "Webhook update returned no row")),
      };
    });
  }
}
